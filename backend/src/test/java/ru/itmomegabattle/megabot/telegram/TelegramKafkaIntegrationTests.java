package ru.itmomegabattle.megabot.telegram;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import ru.itmomegabattle.megabot.auth.SessionService;
import ru.itmomegabattle.megabot.meetings.MeetingNotificationPlanner;
import ru.itmomegabattle.megabot.notifications.BroadcastDispatcher;
import ru.itmomegabattle.megabot.notifications.DeliveryQueue;
import ru.itmomegabattle.megabot.notifications.DeliveryQuota;
import ru.itmomegabattle.megabot.notifications.TelegramTransport;
import tools.jackson.databind.ObjectMapper;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.OffsetSpec;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.common.TopicPartition;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.junit.jupiter.Testcontainers;
import ru.itmomegabattle.megabot.TestcontainersConfiguration;

@SpringBootTest(properties = {
		"megabot.telegram.incoming-mode=kafka-slot",
		"megabot.telegram.kafka-recovery-enabled=false",
		"megabot.telegram.bot-id=123",
		"megabot.telegram.bot-username=megabot_fixture",
		"megabot.telegram.webhook-secret=fixture_secret_01234567890123456789",
		"spring.kafka.bootstrap-servers=${megabot.test.kafka-bootstrap}"
})
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@ActiveProfiles("test")
@Testcontainers(disabledWithoutDocker = true)
@EnabledIfSystemProperty(named = "megabot.test.kafka-bootstrap", matches = "localhost:[0-9]+")
class TelegramKafkaIntegrationTests {
	@Autowired MockMvc mvc;
	@Autowired JdbcTemplate jdbc;
	@Autowired KafkaListenerEndpointRegistry listeners;
	@Autowired SessionService sessions;
	@Autowired MeetingNotificationPlanner planner;
	@Autowired TelegramReplyPlanner replies;
	@Autowired DeliveryQueue queue;
	@Autowired DeliveryQuota quota;
	@Autowired ObjectMapper json;

	@Test
	void webhookPublishesAllowedCommandAndDuplicateProducesOneEffect() throws Exception {
		long updateId = System.currentTimeMillis();
		jdbc.update("""
				insert into users(id,username,real_name,role,telegram_id,registered)
				values ('kafka-organizer','kafkaorganizer','Kafka Organizer','organizer',5101,true)
				""");
		jdbc.update("insert into faculties(id,name) values ('kafka-faculty','Kafka Faculty')");
		jdbc.update("""
				insert into users(id,username,real_name,role,telegram_id,registered)
				values ('kafka-helper','kafkahelper','Kafka Helper','faculty_helper',5102,true)
				""");
		jdbc.update("""
				insert into faculty_memberships(user_id,faculty_id,faculty_role)
				values ('kafka-helper','kafka-faculty','helper')
				""");
		var partition = new TopicPartition("megabot.telegram.commands", 0);
		try (var broker = Admin.create(Map.of("bootstrap.servers", System.getProperty("megabot.test.kafka-bootstrap")))) {
			long initialOffset = endOffset(broker, partition);
			submit(updateId + 1, 9999);
			assertThat(endOffset(broker, partition)).isEqualTo(initialOffset);
			submit(updateId, 5101);
			submit(updateId, 5101);
			long expectedOffset = initialOffset + 2;
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			awaitOffset(broker, partition, expectedOffset);

			replies.materialize(20, "123");
			new BroadcastDispatcher(queue, quota, message -> TelegramTransport.Outcome.sent(52),
					json, "123", DeliveryQuota.Limits.defaults(), null, null, Clock.systemUTC(), null, null, null, null, replies).dispatchOne();
			var slotButton = jdbc.queryForObject("""
					select payload->'replyMarkup'->'inline_keyboard'->0->0->>'callback_data'
					from notification_deliveries where telegram_message_id=52 and status='sent'
					""", String.class);
			long slotUpdate = updateId + 27;
			submitPayload(legacyCallback(slotUpdate, slotUpdate).replace("slot_edit", slotButton));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(legacyCallback(slotUpdate, slotUpdate).replace("slot_edit", slotButton)
					.replace("\"message_id\":51", "\"message_id\":52"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertThat(countReplies(slotUpdate)).isEqualTo(2);

			long viewUpdate = updateId + 3;
			for (var view : Map.of("Встречи", "meetings", "Профиль", "profile", "Мои задачи", "my_tasks", "Меню", "menu", "Назад", "back").entrySet()) {
				submit(viewUpdate, 5101, view.getKey());
				expectedOffset++;
				awaitOffset(broker, partition, expectedOffset);
				assertThat(jdbc.queryForObject("""
						select o.payload->>'command' from outbox_events o join telegram_inbox i on i.id=o.aggregate_id
						where i.bot_id='123' and i.update_id=? and o.event_type='telegram_command_reply'
						""", String.class, viewUpdate)).isEqualTo(view.getValue());
				viewUpdate++;
			}

			submit(updateId + 20, 5102, "Свободные задачи");
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submit(updateId + 21, 5102, "Мои задачи");
			awaitOffset(broker, partition, ++expectedOffset);
			assertThat(jdbc.queryForObject("""
					select o.payload->>'taskFacultyId' from outbox_events o join telegram_inbox i on i.id=o.aggregate_id
					where i.bot_id='123' and i.update_id=? and o.event_type='telegram_command_reply'
					""", String.class, updateId + 21)).isEqualTo("kafka-faculty");

			submit(updateId + 22, 9999, "/start");
			expectedOffset++;
			awaitOffset(broker, partition, expectedOffset);
			assertThat(countReplies(updateId + 22)).isEqualTo(1);
			assertThat(jdbc.queryForObject("select count(*) from users where telegram_id=9999", Long.class)).isZero();

			long callbackUpdate = updateId + 23;
			submitPayload(legacyCallback(callbackUpdate, updateId));
			submitPayload(legacyCallback(callbackUpdate + 1, updateId));
			expectedOffset += 2;
			awaitOffset(broker, partition, expectedOffset);
			assertThat(countReplies(callbackUpdate)).isEqualTo(1);
			assertThat(countReplies(callbackUpdate + 1)).isZero();

			submitPayload(legacyCallback(updateId + 25, updateId + 25)
					.replace("slot_edit", "mr:00000000-0000-0000-0000-000000000001:y"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);

			jdbc.execute("truncate delivery_rate_limits");
			String rsvp = confirmedInvitation();
			submitPayload(legacyCallback(updateId + 26, updateId + 26).replace("slot_edit", rsvp));
			awaitOffset(broker, partition, ++expectedOffset);
			assertThat(jdbc.queryForObject("""
					select rsvp from meeting_invitations where user_id='kafka-organizer'
					""", String.class)).isEqualTo("yes");
			assertThat(countReplies(updateId + 26)).isEqualTo(2);

			long draftUpdate = updateId + 30;
			submit(draftUpdate, 5101, "Назначить собрание");
			awaitOffset(broker, partition, ++expectedOffset);
			confirmDraftReply(draftUpdate, 53);
			submit(draftUpdate + 1, 5101, "Собрать всю команду");
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitDraftReply(draftUpdate + 1, 53, "Собрать всю команду");
			awaitOffset(broker, partition, ++expectedOffset);
			assertThat(jdbc.queryForObject("select step from telegram_meeting_drafts where chat_id=5101 and status='open'",
					String.class)).isEqualTo("topic");

			var eventDate = LocalDate.now(ZoneId.of("Europe/Moscow")).plusDays(3);
			var inputs = java.util.List.of("Kafka meeting topic", "Kafka meeting description",
					eventDate.format(java.time.format.DateTimeFormatter.ofPattern("dd.MM.uuuu")), "18:00");
			for (int step = 0; step < inputs.size(); step++) {
				long previousUpdate = draftUpdate + 1 + step;
				int promptId = 54 + step;
				confirmDraftReply(previousUpdate, promptId);
				submitDraftReply(previousUpdate + 1, promptId, inputs.get(step));
				awaitOffset(broker, partition, ++expectedOffset);
			}
			assertThat(jdbc.queryForObject("""
					select count(*) from meetings where host_id='kafka-organizer' and topic='Kafka meeting topic'
					""", Long.class)).isEqualTo(1);

			jdbc.update("""
					insert into chat_bindings(id,bot_id,chat_id,type,important_thread_id)
					values ('kafka-important','123',-1005101,'important',77)
					""");
			long helpUpdate = updateId + 40;
			submitPayload(groupCommand(helpUpdate, 78, "/help"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(groupCommand(helpUpdate, 77, "/help"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_help", TelegramGroupAccess.HELP_TEXT);
			jdbc.update("""
					insert into tasks(id,title,priority,status,faculty_id,due_at) values
					('kafka-core-task','Kafka core deadline','normal','open',null,now()+interval '1 day'),
					('kafka-faculty-task','Private faculty deadline','normal','open','kafka-faculty',now())
					""");
			submitPayload(groupCommand(helpUpdate + 1, 77, "/meeting@other_bot"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(groupCommand(helpUpdate + 1, 77, "/meeting@MegaBot_Fixture"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_meeting", "Kafka RSVP");
			submitPayload(groupCommand(helpUpdate + 2, 77, "/deadlines"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_deadlines", "Kafka core deadline");
			submitPayload(groupCommand(helpUpdate + 3, 77, "/slots"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_slots", "Kafka Host");
			jdbc.update("update users set birthday_day=29,birthday_month=2 where id='kafka-host'");
			submitPayload(groupCommand(helpUpdate + 4, 77, "/birthdays"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_birthdays", "29.02 — Kafka Host");

			submitPayload(groupCommand(helpUpdate + 5, 77, "/bindteamchat"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			jdbc.update("update users set role='admin',telegram_id=5103 where id='kafka-host'");
			submitPayload(groupCommand(helpUpdate + 5, 77, "/bindteamchat").replace("\"id\":5101", "\"id\":5103"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_bindteamchat", "Командный чат привязан");
			submitPayload(groupCommand(helpUpdate + 6, 78, "/bindimportant").replace("\"id\":5101", "\"id\":5103"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertThat(jdbc.queryForObject("""
					select important_thread_id from chat_bindings where bot_id='123' and chat_id=-1005101 and type='important'
					""", Long.class)).isEqualTo(78L);
			assertGroupDelivery("group_bindimportant", "Топик «ВАЖНОЕ» привязан", 78L);

			long checkin = helpUpdate + 7;
			submitPayload(groupCommand(checkin, 77, "/checkin"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_checkin", "Напиши название переклички");
			submitPayload(groupCommand(checkin + 1, 78, "Kafka checkin title"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(groupCommand(checkin + 1, 77, "Kafka checkin title"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_checkin_title", "Kafka checkin title");
			assertThat(jdbc.queryForObject("""
					select payload->'replyMarkup'->'inline_keyboard'->0->0->>'callback_data'
					from notification_deliveries where payload->>'command'='group_checkin_title'
					""", String.class)).isEqualTo("gc:" + (checkin + 1));

			long mark = helpUpdate + 10;
			submitPayload(checkinCallback(mark, checkin + 1, 78));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(checkinCallback(mark, checkin + 1, 77));
			submitPayload(checkinCallback(mark + 1, checkin + 1, 77));
			expectedOffset += 2;
			awaitOffset(broker, partition, expectedOffset);
			assertThat(jdbc.queryForObject("""
					select count(*) from telegram_group_checkin_attendees where user_id='kafka-organizer'
					""", Long.class)).isEqualTo(1);

			assertCheckinAcknowledgements(mark);

			long membershipUpdate = helpUpdate + 15;
			long observed = System.currentTimeMillis() / 1000;
			submitPayload(membership(membershipUpdate, -1005999, observed, "member"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(membership(membershipUpdate, -1005101, observed, "left"));
			submitPayload(membership(membershipUpdate + 1, -1005101, observed - 1, "member"));
			expectedOffset += 2;
			awaitOffset(broker, partition, expectedOffset);
			assertThat(jdbc.queryForObject("""
					select status from telegram_group_members where chat_id=-1005101 and telegram_id=5104
					""", String.class)).isEqualTo("left");

			submitPayload(membership(membershipUpdate + 2, -1005101, observed, "left").replace("\"id\":5104", "\"id\":5103"));
			awaitOffset(broker, partition, ++expectedOffset);
			submitPayload(membership(membershipUpdate + 3, -1005101, observed, "member").replace("\"id\":5104", "\"id\":5105"));
			awaitOffset(broker, partition, ++expectedOffset);
			submitPayload(groupCommand(membershipUpdate + 4, 77, "/all"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_all", "@kafkaorganizer");
			assertThat(jdbc.queryForObject("""
					select payload->>'text' from notification_deliveries where payload->>'command'='group_all'
					""", String.class)).contains("tg://user?id=5105").doesNotContain("tg://user?id=5104", "@kafkahost", "@kafkahelper");

			jdbc.update("insert into competencies(id,name,scope) values ('kafka-design','Дизайн','core')");
			jdbc.update("insert into user_competencies(user_id,competency_id) values ('kafka-organizer','kafka-design')");
			jdbc.update("update telegram_group_members set status='member' where chat_id=-1005101 and telegram_id=5103");
			submitPayload(groupCommand(membershipUpdate + 5, 77, "/all_design@megabot_fixture Bring <draft>"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_all_design", "@kafkaorganizer");
			assertThat(jdbc.queryForObject("""
					select payload->>'text' from notification_deliveries where payload->>'command'='group_all_design'
					""", String.class)).contains("Bring &lt;draft&gt;").doesNotContain("@kafkahost", "tg://user?id=5105");

			long notice = membershipUpdate + 6;
			submitPayload(groupCommand(notice, 77, "/all_design"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_notice_prompt", "Напиши текст уведомления");
			submitPayload(groupCommand(notice + 1, 78, "Second step <draft>"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);
			submitPayload(groupCommand(notice + 1, 77, "Second step <draft>"));
			awaitOffset(broker, partition, ++expectedOffset);
			assertGroupDelivery("group_notice_text", "Second step &lt;draft&gt;");
			assertThat(jdbc.queryForObject("""
					select payload->>'text' from notification_deliveries where payload->>'command'='group_notice_text'
					""", String.class)).contains("@kafkaorganizer").doesNotContain("@kafkahost");
			submitPayload(groupCommand(notice + 2, 77, "/all_design"));
			awaitOffset(broker, partition, ++expectedOffset);
			submitPayload(groupCommand(notice + 3, 77, "/cancel"));
			awaitOffset(broker, partition, ++expectedOffset);
			submitPayload(groupCommand(notice + 4, 77, "Cancelled text"));
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset);

			var listener = listeners.getListenerContainers().iterator().next();
			listener.stop();
			// Replay records whose SQL effects already committed, as after a lost offset commit.
			broker.alterConsumerGroupOffsets("megabot-telegram",
					Map.of(partition, new OffsetAndMetadata(initialOffset))).all().get(10, TimeUnit.SECONDS);
			listener.start();
			awaitOffset(broker, partition, expectedOffset);
			assertThat(countReplies(updateId)).isEqualTo(1);
			listener.stop();

			long revokedUpdate = updateId + 2;
			submit(revokedUpdate, 5101);
			assertThat(endOffset(broker, partition)).isEqualTo(expectedOffset + 1);
			jdbc.update("update users set active=false, deactivated_at=now() where telegram_id=5101");
			listener.start();
			awaitOffset(broker, partition, expectedOffset + 1);

			assertThat(countReplies(revokedUpdate)).isZero();
			assertThat(jdbc.queryForObject("""
					select last_error from telegram_inbox where bot_id='123' and update_id=?
					""", String.class, revokedUpdate)).isEqualTo("kafka_command_denied");
		}
		assertThat(countReplies(updateId)).isEqualTo(1);
		assertThat(jdbc.queryForObject("""
				select status from telegram_inbox where bot_id='123' and update_id=?
				""", String.class, updateId)).isEqualTo("completed");
	}

	private void assertCheckinAcknowledgements(long firstUpdate) {
		var acknowledged = new java.util.HashSet<String>();
		var edits = new java.util.ArrayList<TelegramTransport.Edit>();
		var transport = new TelegramTransport() {
			@Override public Outcome send(Message message) { return Outcome.sent(72); }

			@Override public Outcome edit(Edit edit) {
				if (edit.chatId() == -1005101) edits.add(edit);
				return Outcome.sent(edit.messageId());
			}

			@Override public Outcome acknowledge(Acknowledgement ack) {
				if (ack.chatId() == -1005101) {
					assertThat(ack.text()).isEqualTo("Отметил");
					acknowledged.add(ack.callbackId());
				}
				return Outcome.acknowledged();
			}
		};
		var dispatcher = new BroadcastDispatcher(queue, quota, transport, json, "123",
				DeliveryQuota.Limits.defaults(), null, null, Clock.systemUTC(), null, null, null, null, replies);
		for (int attempt = 0; attempt < 30 && (acknowledged.size() < 2 || edits.isEmpty()); attempt++) {
			jdbc.execute("truncate delivery_rate_limits");
			if (!dispatcher.dispatchOne()) break;
		}
		assertThat(acknowledged).containsExactlyInAnyOrder("checkin-" + firstUpdate, "checkin-" + (firstUpdate + 1));
		assertThat(edits).singleElement().satisfies(edit -> {
			assertThat(edit.messageId()).isEqualTo(71L);
			assertThat(edit.text()).contains("Отметились: 1", "Kafka Organizer");
			assertThat(edit.keyboard().rows().getFirst().getFirst().text()).isEqualTo("Я здесь · 1");
		});
		assertThat(jdbc.queryForObject("""
				select count(*) from notification_deliveries where payload->>'command'='group_checkin_ack'
				and status='sent' and telegram_message_id is null
				""", Long.class)).isEqualTo(2);
	}

	private static String checkinCallback(long updateId, long checkin, int thread) {
		return """
				{"update_id":%d,"callback_query":{"id":"checkin-%d","data":"gc:%d","chat_instance":"test-group",
				"from":{"id":5101,"is_bot":false},"message":{"message_id":71,"date":%d,"message_thread_id":%d,
				"from":{"id":123,"is_bot":true},"chat":{"id":-1005101,"type":"supergroup"}}}}
				""".formatted(updateId, updateId, checkin, System.currentTimeMillis() / 1000, thread);
	}

	private static String membership(long updateId, long chat, long timestamp, String status) {
		return """
				{"update_id":%d,"chat_member":{"date":%d,"chat":{"type":"supergroup","id":%d},
				"new_chat_member":{"status":"%s","user":{"id":5104,"is_bot":false}}}}
				""".formatted(updateId, timestamp, chat, status);
	}

	private static String groupCommand(long updateId, int threadId, String command) {
		return """
				{"update_id":%d,"message":{"message_id":51,"message_thread_id":%d,"date":%d,"text":"%s",
				"chat":{"type":"supergroup","id":-1005101},"from":{"id":5101,"first_name":"Kafka","is_bot":false}}}
				""".formatted(updateId, threadId, System.currentTimeMillis() / 1000, command);
	}

	private void assertGroupDelivery(String command, String expectedText) {
		assertGroupDelivery(command, expectedText, 77L);
	}

	private void assertGroupDelivery(String command, String expectedText, long thread) {
		var captured = new java.util.concurrent.atomic.AtomicReference<TelegramTransport.Message>();
		var dispatcher = new BroadcastDispatcher(queue, quota, message -> {
			if (message.chatId() == -1005101) captured.set(message);
			return TelegramTransport.Outcome.sent(71);
		}, json, "123", DeliveryQuota.Limits.defaults(), null, null, Clock.systemUTC(), null, null, null, null, replies);
		for (int attempt = 0; attempt < 30 && captured.get() == null; attempt++) {
			jdbc.execute("truncate delivery_rate_limits");
			if (!dispatcher.dispatchOne()) break;
		}
		assertThat(captured.get()).isNotNull();
		assertThat(captured.get().threadId()).isEqualTo(thread);
		assertThat(captured.get().html()).isEqualTo(command.matches("group_all(?:_[a-z0-9_]{1,27})?|group_notice_text"));
		assertThat(captured.get().text()).contains(expectedText).doesNotContain("Private faculty deadline");
		assertThat(jdbc.queryForObject("""
				select status from notification_deliveries where chat_id=-1005101 and message_thread_id=? and payload->>'command'=?
				""", String.class, thread, command)).isEqualTo("sent");
	}

	private void submitDraftReply(long updateId, int promptId, String text) throws Exception {
		var reply = (tools.jackson.databind.node.ObjectNode) json.readTree(message(updateId, 5101, text)).path("message");
		reply.put("message_id", updateId + 1);
		reply.set("reply_to_message", json.valueToTree(Map.of("message_id", promptId,
				"date", System.currentTimeMillis() / 1000, "chat", Map.of("id", 5101, "type", "private"),
				"from", Map.of("id", 123, "is_bot", true, "first_name", "MegaBot"))));
		submitPayload(json.writeValueAsString(Map.of("update_id", updateId, "message", reply)));
	}

	private void confirmDraftReply(long updateId, int promptId) {
		var dispatcher = new BroadcastDispatcher(queue, quota, message -> TelegramTransport.Outcome.sent(promptId),
				json, "123", DeliveryQuota.Limits.defaults(), null, null, Clock.systemUTC(), null, null, null, null, replies);
		replies.materialize(30, "123");
		for (int attempt = 0; attempt < 30; attempt++) {
			jdbc.execute("truncate delivery_rate_limits");
			if (!dispatcher.dispatchOne()) break;
			if (jdbc.queryForObject("""
					select exists(select 1 from notification_deliveries d
					join outbox_events o on o.id=d.command_reply_outbox_id join telegram_inbox i on i.id=o.aggregate_id
					where i.update_id=? and d.status='sent' and d.telegram_message_id=?)
					""", Boolean.class, updateId, promptId)) return;
		}
		throw new AssertionError("Meeting draft reply was not confirmed");
	}

	private String confirmedInvitation() throws Exception {
		jdbc.update("insert into users(id,username,real_name,role,registered) values ('kafka-host','kafkahost','Kafka Host','organizer',true)");
		var session = new jakarta.servlet.http.Cookie("megabot_session", sessions.rotateFor("kafka-host").rawToken());
		var date = LocalDate.now(ZoneId.of("Europe/Moscow")).plusDays(2);
		mvc.perform(post("/api/v1/meetings").cookie(session).header("Origin", "http://localhost")
				.header("Idempotency-Key", "kafka-rsvp-invitation").contentType("application/json")
				.content("""
						{"title":"Kafka RSVP","kind":"meeting","date":"%s","time":"18:00",
						"durationMinutes":60,"expectedVersion":0,"audienceMode":"selected","selectedUserIds":["kafka-organizer"]}
						""".formatted(date))).andExpect(status().isCreated());
		planner.materialize(20, "123");
		var dispatcher = new BroadcastDispatcher(queue, quota, message -> TelegramTransport.Outcome.sent(51),
				json, "123", DeliveryQuota.Limits.defaults(), null, null, Clock.systemUTC(), planner);
		dispatcher.dispatchOne();
		return jdbc.queryForObject("""
				select payload->'replyMarkup'->'inline_keyboard'->0->0->>'callback_data'
				from notification_deliveries where recipient_id='kafka-organizer' and status='sent' and category='meeting_event'
				""", String.class);
	}

	private void submit(long updateId, long sender) throws Exception {
		submit(updateId, sender, "/slots");
	}

	private void submit(long updateId, long sender, String command) throws Exception {
		submitPayload(message(updateId, sender, command));
	}

	private void submitPayload(String payload) throws Exception {
		mvc.perform(post(TelegramWebhookIntegrationTests.PATH).contentType("application/json")
				.header(TelegramWebhookController.SECRET_HEADER, TelegramWebhookIntegrationTests.SECRET)
				.content(payload)).andExpect(status().isOk());
	}

	private static long endOffset(Admin broker, TopicPartition partition) throws Exception {
		return broker.listOffsets(Map.of(partition, OffsetSpec.latest())).all().get(5, TimeUnit.SECONDS).get(partition).offset();
	}

	private static void awaitOffset(Admin broker, TopicPartition partition, long expectedOffset) throws Exception {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(25);
		while (committedOffset(broker, partition) < expectedOffset && System.nanoTime() < deadline) Thread.sleep(100);
		assertThat(committedOffset(broker, partition)).isEqualTo(expectedOffset);
	}

	private static long committedOffset(Admin broker, TopicPartition partition) throws Exception {
		var offset = broker.listConsumerGroupOffsets("megabot-telegram").partitionsToOffsetAndMetadata()
				.get(5, TimeUnit.SECONDS).get(partition);
		return offset == null ? -1 : offset.offset();
	}

	private long countReplies(long updateId) {
		return jdbc.queryForObject("""
				select count(*) from outbox_events o join telegram_inbox i on i.id=o.aggregate_id
				where i.bot_id='123' and i.update_id=? and o.event_type='telegram_command_reply'
				""", Long.class, updateId);
	}

	private static String legacyCallback(long updateId, long callbackId) {
		long now = System.currentTimeMillis() / 1000;
		return """
				{"update_id":%d,"callback_query":{"id":"legacy-%d","data":"slot_edit","chat_instance":"test-private",
				"from":{"id":5101,"is_bot":false},"message":{"message_id":51,"date":%d,
				"from":{"id":123,"is_bot":true},"chat":{"id":5101,"type":"private"}}}}
				""".formatted(updateId, callbackId, now);
	}

	private static String message(long updateId, long sender, String command) {
		return """
				{"update_id":%d,"message":{"message_id":51,"date":%d,"text":"%s",
				"chat":{"type":"private","id":%d},"from":{"id":%d,"first_name":"Kafka","is_bot":false}}}
				""".formatted(updateId, System.currentTimeMillis() / 1000, command, sender, sender);
	}
}
