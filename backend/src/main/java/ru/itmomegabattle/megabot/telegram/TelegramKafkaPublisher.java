package ru.itmomegabattle.megabot.telegram;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.apache.kafka.common.KafkaException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;
import ru.itmomegabattle.megabot.common.ApiException;
import tools.jackson.databind.ObjectMapper;

@Component
class TelegramKafkaPublisher {
	private final KafkaTemplate<String, String> kafka;
	private final ObjectMapper json;
	private final TelegramKafkaAdmission admission;
	private final String topic;
	private final TelegramGroupAccess groups;
	private final TelegramInbox inbox;

	TelegramKafkaPublisher(KafkaTemplate<String, String> kafka, ObjectMapper json, TelegramKafkaAdmission admission, TelegramGroupAccess groups, TelegramInbox inbox,
			@Value("${megabot.telegram.kafka-topic:megabot.telegram.commands}") String topic) {
		this.kafka = kafka;
		this.json = json;
		this.admission = admission;
		this.groups = groups;
		this.inbox = inbox;
		this.topic = topic;
	}

	Long publish(String botId, byte[] payload) {
		var update = TelegramInbox.parseUpdate(json, botId, payload);
		var command = groups.command(update);
		boolean allowed = TelegramGroupAccess.isMembershipUpdate(update) ? groups.membershipAllowed(botId, update)
				: TelegramGroupAccess.isCheckinCallback(update)
				? groups.confirmedAttendance(botId, update).isPresent() : command != null
				? groups.authorizedSource(botId, update.path("message"), command)
					.filter(source -> !"checkin_title".equals(command) || (groups.titleAllowed(botId, source, update.path("message")) || (!update.path("message").path("text").asText().strip().startsWith("/") && groups.noticePending(botId, source)))).isPresent()
				: admission.allowsPrivateCommand(botId, update);
		if (!allowed) return null;
		inbox.accept(botId, payload);
		try {
			kafka.send(topic, TelegramInbox.chatKey(botId, update), new String(payload, StandardCharsets.UTF_8))
					.get(5, TimeUnit.SECONDS);
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw unavailable();
		} catch (ExecutionException | TimeoutException | KafkaException | org.springframework.kafka.KafkaException unavailable) {
			throw unavailable();
		}
		return update.path("update_id").longValue();
	}

	private static ApiException unavailable() {
		return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "telegram_kafka_unavailable",
				"Приём Telegram updates временно недоступен");
	}
}
