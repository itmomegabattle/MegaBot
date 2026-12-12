package ru.itmomegabattle.megabot.telegram;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import ru.itmomegabattle.megabot.notifications.OutboxWriter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Component;
import org.springframework.scheduling.annotation.Scheduled;
import tools.jackson.databind.ObjectMapper;

@Component
@ConditionalOnProperty(name = "megabot.telegram.incoming-mode", havingValue = "kafka-slot")
class TelegramKafkaConsumer {
	private final String botId;
	private final ObjectMapper json;
	private final JdbcClient jdbc;
	private final TelegramKafkaAdmission admission;
	private final TelegramPrivateCommandHandler commands;
	private final TelegramInbox inbox;
	private final TelegramCommandWorker worker;
	private final boolean recoveryEnabled;
	private final TelegramGroupAccess groups;
	private final OutboxWriter outbox;

	TelegramKafkaConsumer(@Value("${megabot.telegram.bot-id}") String botId, ObjectMapper json, JdbcClient jdbc,
			TelegramKafkaAdmission admission, TelegramPrivateCommandHandler commands, TelegramInbox inbox,
			TelegramCommandWorker worker, TelegramGroupAccess groups, OutboxWriter outbox,
			@Value("${megabot.telegram.kafka-recovery-enabled:true}") boolean recoveryEnabled) {
		this.botId = botId;
		this.json = json;
		this.jdbc = jdbc;
		this.admission = admission;
		this.commands = commands;
		this.inbox = inbox;
		this.worker = worker;
		this.recoveryEnabled = recoveryEnabled;
		this.groups = groups;
		this.outbox = outbox;
	}

	@KafkaListener(topics = "${megabot.telegram.kafka-topic:megabot.telegram.commands}",
			groupId = "${megabot.telegram.kafka-group:megabot-telegram}")
	public void consume(String payload) {
		// Kafka can also contain records admitted before webhook-side inbox persistence.
		inbox.accept(botId, payload.getBytes(StandardCharsets.UTF_8));
		worker.processOne(botId, this::handle);
	}

	@Scheduled(fixedDelay = 1000)
	void recover() {
		if (!recoveryEnabled) return;
		for (int i = 0; i < 20 && worker.processOne(botId, this::handle); i++) {
			// Bound each pass so the scheduler yields to other jobs.
		}
	}

	private void handle(TelegramInboxQueue.Lease lease) {
		var update = json.readTree(lease.payload());
		var id = lease.id();
		long updateId = lease.updateId();
		if (TelegramGroupAccess.isMembershipUpdate(update)) {
			if (groups.membershipAllowed(botId, update)) groups.recordMembership(update);
			else throw new CommandDenied();
			return;
		}
		var callback = update.get("callback_query");
		long senderId = (callback == null ? update.path("message") : callback).path("from").path("id").asLong();
		// RSVP acquires row locks in meeting-before-user order inside its domain service.
		if (callback == null || TelegramGroupAccess.isCheckinCallback(update) || TelegramMeetingCallbackHandler.legacy(update)) {
			jdbc.sql("select id from users where telegram_id=:sender for update")
					.param("sender", senderId).query(String.class).optional();
		}
		if (TelegramGroupAccess.isCheckinCallback(update)) {
			var attendance = groups.confirmedAttendance(botId, update);
			if (attendance.isEmpty()) throw new CommandDenied();
			else {
				boolean added = groups.markAttendance(attendance.get());
				outbox.write("telegram_inbox", id, "telegram_group_reply",
						"telegram:group_checkin_ack:" + botId + ":" + updateId,
						json.writeValueAsString(TelegramGroupAccess.attendanceAck(json, botId, attendance.get(), update)), Instant.now());
				if (added) outbox.write("telegram_inbox", id, "telegram_group_reply",
						"telegram:group_checkin_edit:" + botId + ":" + updateId,
						json.writeValueAsString(groups.attendanceEdit(json, botId, attendance.get(), update)), Instant.now());
			}
			return;
		}
		var groupCommand = groups.command(update);
		if (groupCommand != null) {
			var source = groups.authorizedSource(botId, update.path("message"), groupCommand);
			if (source.isEmpty() || !groups.applyBinding(botId, source.get(), groupCommand)) {
				throw new CommandDenied();
			}
			var group = source.get();
			var message = update.path("message");
			var notice = "checkin_title".equals(groupCommand) && !message.path("text").asText().strip().startsWith("/")
					? groups.consumeNotice(botId, group, id) : java.util.Optional.<String>empty();
			if (notice.isPresent()) groupCommand = "notice_text";
			if (!groups.handleNoticePrompt(botId, group, groupCommand, message, id)
					|| ("checkin_title".equals(groupCommand) && !groups.createCheckin(botId, group, message, id))) {
				throw new CommandDenied();
			}
			groups.updateCheckinPrompt(botId, group, groupCommand, id);
			var reply = groups.reply(json, botId, group, groupCommand, update, notice.orElse(null));
			outbox.write("telegram_inbox", id, "telegram_group_reply",
					"telegram:group_" + groupCommand + ":" + botId + ":" + updateId, json.writeValueAsString(reply), Instant.now());
		} else if (admission.allowsPrivateCommand(botId, update)) {
			commands.handle(lease);
		} else {
			throw new CommandDenied();
		}
	}

	static class CommandDenied extends RuntimeException {}
}
