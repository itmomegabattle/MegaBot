package ru.itmomegabattle.megabot.telegram;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import ru.itmomegabattle.megabot.meetings.TelegramMeetingRsvp;
import ru.itmomegabattle.megabot.meetings.TelegramMeetingDraftService;
import ru.itmomegabattle.megabot.tasks.TelegramTaskText;
import ru.itmomegabattle.megabot.team.UserEntity;
import ru.itmomegabattle.megabot.team.UserRepository;
import tools.jackson.databind.JsonNode;

/** Admission policy for supported private commands. Identity binding remains in the command transaction. */
@Component
class TelegramKafkaAdmission {
	private final UserRepository users;
	private final JdbcClient jdbc;
	private final TelegramMeetingRsvp rsvp;
	private final TelegramSlotCallbackHandler slots;
	private final TelegramMeetingDraftService drafts;

	TelegramKafkaAdmission(UserRepository users, JdbcClient jdbc, TelegramMeetingRsvp rsvp, TelegramSlotCallbackHandler slots, TelegramMeetingDraftService drafts) {
		this.users = users;
		this.jdbc = jdbc;
		this.rsvp = rsvp;
		this.slots = slots;
		this.drafts = drafts;
	}

	boolean allowsPrivateCommand(String botId, JsonNode update) {
		if (update.has("callback_query")) return allowsCallback(botId, update);
		var message = update.path("message");
		if (!"private".equals(message.path("chat").path("type").asText())
				|| !message.path("text").isString()) {
			return false;
		}
		var input = message.path("text").asText();
		var command = TelegramPrivateCommandHandler.command(input);
		boolean draftInput = command == null || "meeting_audience".equals(command);
		boolean taskView = command != null && TelegramTaskText.supported(command);
		boolean onboarding = "start".equals(command) || "help".equals(command);
		boolean navigation = "menu".equals(command) || "back".equals(command);
		if (!onboarding && !taskView && !navigation && !draftInput && !"meeting_begin".equals(command)
				&& !"slots".equals(command) && !"meetings".equals(command) && !"profile".equals(command)) return false;
		try {
			var sender = TelegramPrivateCommandHandler.privateSender(message, botId, TelegramInbox.chatKey(botId, update));
			if (onboarding) return true;
			return users.findByTelegramId(sender.id()).filter(UserEntity::isActive)
					.filter(user -> !taskView || user.isRegistered())
					.filter(user -> allowsRole(user, command))
					.filter(user -> !draftInput || drafts.inputAllowed(botId, sender.id(), input, message, command != null))
					.isPresent();
		} catch (TelegramPrivateCommandHandler.InvalidPrivateCommand invalid) {
			return false;
		}
	}
	private boolean allowsCallback(String botId, JsonNode update) {
		if (!TelegramMeetingCallbackHandler.supported(update) && !TelegramSlotCallbackHandler.supported(update)) return false;
		var callback = update.path("callback_query");
		var id = callback.path("id");
		if (!id.isString() || id.asText().isBlank() || id.asText().getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 256
				|| !java.nio.charset.StandardCharsets.UTF_8.newEncoder().canEncode(id.asText())) return false;
		try {
			TelegramSlotCallbackHandler.requirePrivateSource(botId, TelegramInbox.chatKey(botId, update), callback);
			long chat = callback.path("from").path("id").longValue();
			if (TelegramSlotCallbackHandler.supported(update)) {
				return slots.callbackAllowed(botId, chat, callback.path("message").path("message_id").longValue(),
						callback.path("data").asText());
			}
			if (!TelegramMeetingCallbackHandler.legacy(update)) {
				return rsvp.callbackAllowed(botId, chat, callback.path("message").path("message_id").longValue(),
						callback.path("data").asText());
			}
			return users.findByTelegramId(chat)
					.filter(UserEntity::isActive).filter(user -> allowsRole(user, "legacy_callback")).isPresent();
		} catch (TelegramSlotCallbackHandler.InvalidCallback invalid) {
			return false;
		}
	}

	private boolean allowsRole(UserEntity user, String command) {
		var role = user.getRole();
		if ("admin".equals(role) || "organizer".equals(role)) return true;
		if (!"my_tasks".equals(command) || (!"faculty_helper".equals(role) && !"faculty_responsible".equals(role))) return false;
		return jdbc.sql("""
				select exists(select 1 from faculty_memberships m join faculties f on f.id=m.faculty_id
				where m.user_id=:user and f.active)
				""").param("user", user.getId()).query(Boolean.class).single();
	}
}
