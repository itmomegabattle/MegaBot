package ru.itmomegabattle.megabot.telegram;

import java.time.LocalDate;
import java.util.Optional;
import ru.itmomegabattle.megabot.availability.AvailabilitySubmissionService;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

@Component
public class TelegramGroupAccess {
	private final JdbcClient jdbc;
	private final String botUsername;
	private final AvailabilitySubmissionService availability;

	TelegramGroupAccess(JdbcClient jdbc, AvailabilitySubmissionService availability,
			@org.springframework.beans.factory.annotation.Value("${megabot.telegram.bot-username:}") String botUsername) {
		this.jdbc = jdbc;
		this.botUsername = botUsername.toLowerCase(java.util.Locale.ROOT);
		this.availability = availability;
	}

	String command(JsonNode update) {
		var message = update.path("message");
		if (update.has("callback_query") || message.path("chat").path("id").asLong() >= 0) return null;
		var text = message.path("text").asText().strip().toLowerCase(java.util.Locale.ROOT);
		var first = text.split("\\s+", 2)[0];
		if (!botUsername.isEmpty() && first.endsWith("@" + botUsername)) {
			first = first.substring(0, first.length() - botUsername.length() - 1);
		}
		if (first.equals("/all")) return "all";
		if (first.matches("/all_[a-z0-9_]{1,27}") && competency(first.substring(1)).isPresent()) return text.split("\\s+", 2).length == 1 ? "notice_prompt" : first.substring(1);
		if (!botUsername.isEmpty() && text.endsWith("@" + botUsername)) {
			text = text.substring(0, text.length() - botUsername.length() - 1);
		}
		if (text.startsWith("/checkin ") || (!text.startsWith("/") && !text.isBlank())) return "checkin_title";
		return switch (text) {
			case "/help" -> "help";
			case "/meeting" -> "meeting";
			case "/deadlines" -> "deadlines";
			case "/slots" -> "slots";
			case "/birthdays" -> "birthdays";
			case "/bindteamchat" -> "bindteamchat";
			case "/bindimportant" -> "bindimportant";
			case "/checkin" -> "checkin";
			case "/cancel" -> "cancel";
			default -> null;
		};
	}

	public static final String HELP_TEXT = "Команды MegaBot: /all, /meeting, /deadlines, /slots, /birthdays, /checkin";

	JsonNode reply(tools.jackson.databind.ObjectMapper json, String bot, Source group, String command, JsonNode update, String noticeCompetency) {
		var message = update.path("message");
		var reply = json.createObjectNode().put("botId", bot).put("chatId", group.chatId())
				.put("actorId", group.userId()).put("command", "group_" + command).put("text", "notice_text".equals(command) ? noticeText(message, group, noticeCompetency) : "checkin_title".equals(command) ? title(message) + "\n\nОтметились: 0\nПока никто" : replyText(command, group));
		if (group.threadId() != null) reply.put("threadId", group.threadId());
		if (command.equals("all") || command.startsWith("all_")) {
			var parts = message.path("text").asText().strip().split("\\s+", 2);
			if (parts.length == 2) {
				var text = escapeHtml(parts[1].replace("@", "@\u200B")) + "\n\n" + reply.path("text").asText();
				reply.put("text", text.length() <= 4000 ? text : "Уведомление слишком длинное для одного сообщения.");
			}
		}
		if ("checkin_title".equals(command)) {
			var button = new ru.itmomegabattle.megabot.notifications.TelegramTransport.InlineButton(
					"Я здесь · 0", "gc:" + update.path("update_id").longValue());
			reply.set("replyMarkup", json.valueToTree(
					new ru.itmomegabattle.megabot.notifications.TelegramTransport.InlineKeyboard(
							java.util.List.of(java.util.List.of(button))).markup()));
		}
		return reply;
	}

	private String replyText(String command, Source group) {
		if (command.startsWith("all_")) return mentions(group, competency(command).orElseThrow());
		return switch (command) {
			case "help" -> HELP_TEXT;
			case "notice_prompt" -> "Напиши текст уведомления следующим сообщением. Для отмены: /cancel";
			case "all" -> mentions(group, null);
			case "bindteamchat" -> "Командный чат привязан к MegaBot.";
			case "bindimportant" -> "Топик «ВАЖНОЕ» привязан.";
			case "checkin" -> "Напиши название переклички следующим сообщением. Для отмены: /cancel";
			case "cancel" -> "Ожидание ввода отменено.";
			case "meeting" -> jdbc.sql("""
					select title || ' · ' || to_char(starts_at at time zone 'Europe/Moscow','DD.MM.YYYY HH24:MI')
					from meetings where status='scheduled' and starts_at+make_interval(mins=>duration_minutes)>clock_timestamp()
					order by starts_at,id limit 1
					""").query(String.class).optional().map(text -> "Ближайшая встреча\n\n" + text)
					.orElse("Ближайших встреч нет.");
			case "deadlines" -> {
				var tasks = jdbc.sql("""
						select coalesce(to_char(due_at at time zone 'Europe/Moscow','DD.MM.YYYY'),'без даты') || ' — ' || title
						from tasks where status not in ('completed','cancelled') and faculty_id is null and not faculty_all
						order by due_at nulls last,id limit 10
						""").query(String.class).list();
				yield tasks.isEmpty() ? "Активных задач нет." : "Ближайшие дедлайны\n\n• " + String.join("\n• ", tasks);
			}
			case "slots" -> {
				var week = jdbc.sql("select date_trunc('week',clock_timestamp() at time zone 'Europe/Moscow')::date")
						.query(LocalDate.class).single();
				var missing = jdbc.sql("""
						select id,real_name from users where active and registered and role in ('admin','organizer')
						order by real_name,id
						""").query((row, index) -> java.util.Map.entry(row.getString("id"), row.getString("real_name")))
						.list().stream().filter(user -> !availability.submitted(user.getKey(), week)).map(java.util.Map.Entry::getValue).toList();
				yield missing.isEmpty() ? "Все участники отметили слоты на неделю."
						: "Ещё не отметили слоты (" + missing.size() + "):\n" + String.join(", ", missing);
			}
			case "birthdays" -> {
				var upcoming = jdbc.sql("""
						with today as (select (clock_timestamp() at time zone 'Europe/Moscow')::date as date)
						select to_char(birthday.date,'DD.MM') || ' — ' || u.real_name
						from users u cross join today cross join lateral (
							select date::date from generate_series(today.date,today.date+interval '8 years',interval '1 day') date
							where extract(month from date)=u.birthday_month and extract(day from date)=u.birthday_day
							limit 1
						) birthday
						where u.active and u.registered and u.role in ('admin','organizer')
						order by birthday.date,u.id limit 5
						""").query(String.class).list();
				yield upcoming.isEmpty() ? "Даты рождения пока не заполнены."
						: "Ближайшие дни рождения\n\n• " + String.join("\n• ", upcoming);
			}
			default -> throw new IllegalArgumentException("unsupported_group_command");
		};
	}

	private Optional<String> competency(String command) {
		var matches = jdbc.sql("select id,name from competencies where scope='core' and active")
				.query((row, index) -> java.util.Map.entry(row.getString("id"), row.getString("name")))
				.list().stream().filter(entry -> command.equals("all_" + slug(entry.getValue()))).limit(2).toList();
		return matches.size() == 1 ? Optional.of(matches.getFirst().getKey()) : Optional.empty();
	}

	private static String slug(String name) {
		String text = name.strip().toLowerCase(java.util.Locale.ROOT);
		if (text.matches("partners?|партн[её]ры|партн[её]рка|партн[её]рство")) return "partners";
		if (text.matches("sound|audio|звук")) return "sound";
		if (text.matches("design|дизайн")) return "design";
		if (text.matches("production|продакшн")) return "production";
		if (text.matches("smm|смм")) return "smm";
		String cyrillic = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
		String[] latin = {"a","b","v","g","d","e","e","zh","z","i","i","k","l","m","n","o","p","r","s","t","u","f","h","ts","ch","sh","sch","","y","","e","yu","ya"};
		var result = new StringBuilder();
		for (char ch : text.toCharArray()) {
			int index = cyrillic.indexOf(ch);
			result.append(index < 0 ? String.valueOf(ch) : latin[index]);
		}
		var slug = result.toString().replaceAll("[^a-z0-9]+", "_").replaceAll("^_+|_+$", "");
		return slug.isEmpty() ? "block" : slug.substring(0, Math.min(27, slug.length()));
	}

	private String mentions(Source group, String competency) {
		var mentions = jdbc.sql("""
				with team as (
					select u.telegram_id, u.real_name, lower(ltrim(u.username,'@')) as username
					from users u left join telegram_group_members m on m.chat_id=:chat and m.telegram_id=u.telegram_id
					where u.active and u.registered and u.role in ('admin','organizer')
					and coalesce(m.status,'member') not in ('left','kicked')
						and (cast(:competency as text) is null or exists(select 1 from user_competencies uc
							where uc.user_id=u.id and uc.competency_id=:competency))
				)
				select telegram_id,real_name,username from team
				union all
				select m.telegram_id,'Участник',null from telegram_group_members m
				where cast(:competency as text) is null and m.chat_id=:chat and m.status not in ('left','kicked')
				and not exists(select 1 from users u where u.telegram_id=m.telegram_id)
				order by real_name,telegram_id
				""").param("chat", group.chatId()).param("competency", competency, java.sql.Types.VARCHAR).query((row, index) -> {
					var username = row.getString("username");
					var telegram = row.getObject("telegram_id", Long.class);
					if (username != null && username.matches("[a-z0-9_]{5,32}")) return "@" + username;
					if (telegram == null || telegram <= 0) return "";
					return "<a href=\"tg://user?id=" + telegram + "\">"
							+ escapeHtml(row.getString("real_name")) + "</a>";
				}).list().stream().filter(mention -> !mention.isEmpty()).distinct().toList();
		var text = "Внимание, команда!\n\n" + String.join(" ", mentions);
		return mentions.isEmpty() ? "Нет участников, которых можно упомянуть."
				: text.length() > 4000 ? "Список упоминаний слишком длинный для одного сообщения." : text;
	}

	private static String escapeHtml(String text) {
		return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
	}

	Optional<Source> authorizedSource(String botId, JsonNode message, String command) {
		var chat = message.path("chat");
		var from = message.path("from");
		var type = chat.path("type").asText();
		var chatId = chat.path("id");
		var senderId = from.path("id");
		var thread = message.get("message_thread_id");
		if ((!type.equals("group") && !type.equals("supergroup")) || !integer(chatId) || chatId.longValue() >= 0
				|| !positive(senderId) || !positive(message.path("message_id")) || !positive(message.path("date"))
				|| !from.path("is_bot").isBoolean() || from.path("is_bot").booleanValue()
				|| message.has("sender_chat") || message.has("forward_origin") || message.has("via_bot")
				|| message.has("business_connection_id") || (thread != null && !positive(thread))) {
			return Optional.empty();
		}
		Long threadId = thread == null ? null : thread.longValue();
		boolean binding = "bindteamchat".equals(command) || "bindimportant".equals(command);
		if ("bindimportant".equals(command) && threadId == null) return Optional.empty();
		return jdbc.sql("""
				select u.id from users u
				where u.telegram_id=:sender and u.active and u.registered and u.role in ('admin','organizer')
				and ((:binding and u.role='admin') or (not :binding and exists(
				select 1 from chat_bindings b where b.bot_id=:bot and b.chat_id=:chat
				and (b.type='team' or (b.type='important' and b.important_thread_id=:thread)))))
				""").param("bot", botId).param("chat", chatId.longValue()).param("sender", senderId.longValue())
				.param("binding", binding).param("thread", threadId, java.sql.Types.BIGINT)
				.query(String.class).optional()
				.map(userId -> new Source(userId, senderId.longValue(), chatId.longValue(), threadId));
	}

	static boolean isMembershipUpdate(JsonNode update) {
		return update.has("chat_member");
	}

	boolean membershipAllowed(String bot, JsonNode update) {
		var event = update.path("chat_member");
		var chat = event.path("chat");
		var type = chat.path("type").asText();
		var member = event.path("new_chat_member");
		var status = member.path("status").asText();
		var user = member.path("user");
		if ((!type.equals("group") && !type.equals("supergroup")) || !integer(chat.path("id")) || chat.path("id").longValue() >= 0
				|| !positive(event.path("date")) || event.path("date").longValue() > 253402300799L
				|| !positive(user.path("id")) || !user.path("is_bot").isBoolean() || user.path("is_bot").booleanValue()
				|| !java.util.Set.of("creator", "administrator", "member", "restricted", "left", "kicked").contains(status)
				|| ("restricted".equals(status) && !member.path("is_member").isBoolean())) return false;
		return jdbc.sql("""
				select exists(select 1 from chat_bindings where bot_id=:bot and chat_id=:chat and type in ('team','important'))
				""").param("bot", bot).param("chat", chat.path("id").longValue()).query(Boolean.class).single();
	}

	void recordMembership(JsonNode update) {
		var event = update.path("chat_member");
		var member = event.path("new_chat_member");
		var status = member.path("status").asText();
		if ("restricted".equals(status) && !member.path("is_member").booleanValue()) status = "left";
		jdbc.sql("""
				insert into telegram_group_members(chat_id,telegram_id,status,observed_at)
				values (:chat,:user,:status,to_timestamp(:observed))
				on conflict (chat_id,telegram_id) do update set status=excluded.status,observed_at=excluded.observed_at
				where telegram_group_members.observed_at<=excluded.observed_at
				""").param("chat", event.path("chat").path("id").longValue())
				.param("user", member.path("user").path("id").longValue()).param("status", status)
				.param("observed", event.path("date").longValue()).update();
	}

	static boolean isCheckinCallback(JsonNode update) {
		return update.path("callback_query").path("data").asText().matches("gc:[0-9]{1,19}");
	}

	Optional<Attendance> confirmedAttendance(String bot, JsonNode update) {
		var callback = update.path("callback_query");
		var message = callback.path("message");
		var provider = message.path("from");
		var id = callback.path("id");
		if (!isCheckinCallback(update) || !message.isObject() || !provider.path("is_bot").asBoolean()
				|| !positive(provider.path("id")) || !bot.equals(provider.path("id").asText())
				|| !id.isString() || id.asText().isBlank() || id.asText().getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 256
				|| callback.has("inline_message_id") || callback.has("game_short_name")) return Optional.empty();
		long sourceUpdate;
		try {
			sourceUpdate = Long.parseLong(callback.path("data").asText().substring(3));
		} catch (NumberFormatException invalid) {
			return Optional.empty();
		}
		var source = (tools.jackson.databind.node.ObjectNode) message.deepCopy();
		source.set("from", callback.path("from"));
		var actor = authorizedSource(bot, source, "checkin_attendance");
		if (actor.isEmpty()) return Optional.empty();
		var group = actor.get();
		return jdbc.sql("""
				select c.id from telegram_inbox i join telegram_group_checkins c on c.id=i.id
				join outbox_events o on o.aggregate_id=i.id and o.event_type='telegram_group_reply'
				join notification_deliveries d on d.command_reply_outbox_id=o.id
				where i.bot_id=:bot and i.update_id=:update and i.status='completed'
				and c.bot_id=i.bot_id and c.chat_id=:chat and c.message_thread_id is not distinct from :thread
				and o.status='completed' and d.status='sent' and d.chat_id=c.chat_id
				and d.message_thread_id is not distinct from c.message_thread_id and d.telegram_message_id=:message
				and d.payload->'replyMarkup'->'inline_keyboard'->0->0->>'callback_data'=:button
				""").param("bot", bot).param("update", sourceUpdate).param("chat", group.chatId())
				.param("thread", group.threadId(), java.sql.Types.BIGINT).param("message", message.path("message_id").longValue())
				.param("button", callback.path("data").asText()).query(String.class).optional()
				.map(checkin -> new Attendance(checkin, group));
	}

	static JsonNode attendanceAck(tools.jackson.databind.ObjectMapper json, String bot, Attendance attendance, JsonNode update) {
		var source = attendance.source();
		var ack = json.createObjectNode().put("botId", bot).put("chatId", source.chatId()).put("actorId", source.userId())
				.put("command", "group_checkin_ack").put("operation", "ack").put("text", "Отметил")
				.put("sourceCallbackId", update.path("callback_query").path("id").asText())
				.put("checkinId", attendance.checkinId());
		if (source.threadId() != null) ack.put("threadId", source.threadId());
		return ack;
	}

	JsonNode attendanceEdit(tools.jackson.databind.ObjectMapper json, String bot, Attendance attendance, JsonNode update) {
		var id = attendance.checkinId();
		var title = jdbc.sql("select title from telegram_group_checkins where id=:id")
				.param("id", id).query(String.class).single();
		var count = jdbc.sql("select count(*) from telegram_group_checkin_attendees where checkin_id=:id")
				.param("id", id).query(Long.class).single();
		var names = jdbc.sql("""
				select left(u.real_name,100) from telegram_group_checkin_attendees a join users u on u.id=a.user_id
				where a.checkin_id=:id order by a.attended_at,u.id limit 25
				""").param("id", id).query(String.class).list();
		var callback = update.path("callback_query");
		var edit = (tools.jackson.databind.node.ObjectNode) attendanceAck(json, bot, attendance, update);
		edit.put("command", "group_checkin_edit").put("operation", "edit").put("attendanceCount", count)
				.put("targetMessageId", callback.path("message").path("message_id").longValue())
				.put("text", title + "\n\nОтметились: " + count + "\n• " + String.join("\n• ", names)
						+ (count > names.size() ? "\nИ ещё " + (count - names.size()) : ""));
		var button = new ru.itmomegabattle.megabot.notifications.TelegramTransport.InlineButton(
				"Я здесь · " + count, callback.path("data").asText());
		edit.set("replyMarkup", json.valueToTree(new ru.itmomegabattle.megabot.notifications.TelegramTransport.InlineKeyboard(
				java.util.List.of(java.util.List.of(button))).markup()));
		return edit;
	}

	boolean markAttendance(Attendance attendance) {
		return jdbc.sql("""
				insert into telegram_group_checkin_attendees(checkin_id,user_id) values (:checkin,:user)
				on conflict (checkin_id,user_id) do nothing
				""").param("checkin", attendance.checkinId()).param("user", attendance.source().userId()).update() == 1;
	}

	record Attendance(String checkinId, Source source) {}

	private String noticeText(JsonNode message, Source group, String competency) {
		var text = escapeHtml(message.path("text").asText().strip().replace("@", "@\u200B"))
				+ "\n\n" + mentions(group, competency);
		return text.length() <= 4000 ? text : "Уведомление слишком длинное для одного сообщения.";
	}

	boolean noticePending(String bot, Source group) {
		return noticePrompt(bot, group).query(String.class).optional().isPresent();
	}

	private org.springframework.jdbc.core.simple.JdbcClient.StatementSpec noticePrompt(String bot, Source group) {
		return jdbc.sql("select competency_id from telegram_group_notice_prompts " + NOTICE_SCOPE)
				.param("bot", bot).param("chat", group.chatId()).param("thread", group.threadId() == null ? 0L : group.threadId())
				.param("actor", group.userId());
	}

	private static final String NOTICE_SCOPE = """
			where bot_id=:bot and chat_id=:chat and thread_key=:thread and actor_id=:actor
			  and consumed_update_id is null and expires_at>clock_timestamp()
			  and exists(select 1 from competencies c where c.id=competency_id and c.scope='core' and c.active)
			""";

	Optional<String> consumeNotice(String bot, Source group, String updateId) {
		return jdbc.sql("update telegram_group_notice_prompts set consumed_update_id=:update " + NOTICE_SCOPE + " returning competency_id")
				.param("update", updateId).param("bot", bot).param("chat", group.chatId())
				.param("thread", group.threadId() == null ? 0L : group.threadId()).param("actor", group.userId())
				.query(String.class).optional();
	}

	Optional<String> consumedNotice(String bot, Source group, long updateId) {
		return jdbc.sql("""
				select p.competency_id from telegram_group_notice_prompts p
				join telegram_inbox i on i.id=p.consumed_update_id and i.bot_id=p.bot_id
				join competencies c on c.id=p.competency_id and c.active and c.scope='core'
				where p.bot_id=:bot and p.chat_id=:chat and p.thread_key=:thread and p.actor_id=:actor and i.update_id=:update
				""").param("bot", bot).param("chat", group.chatId()).param("thread", group.threadId() == null ? 0L : group.threadId())
				.param("actor", group.userId()).param("update", updateId).query(String.class).optional();
	}

	boolean handleNoticePrompt(String bot, Source group, String command, JsonNode message, String updateId) {
		if (!"notice_prompt".equals(command) && !"cancel".equals(command) && !"checkin".equals(command)) return true;
		long thread = group.threadId() == null ? 0 : group.threadId();
		jdbc.sql("""
				delete from telegram_group_notice_prompts where bot_id=:bot and chat_id=:chat
				and thread_key=:thread and actor_id=:actor and consumed_update_id is null
				""").param("bot", bot).param("chat", group.chatId()).param("thread", thread)
				.param("actor", group.userId()).update();
		if (!"notice_prompt".equals(command)) return true;
		var name = message.path("text").asText().strip().substring(1).toLowerCase(java.util.Locale.ROOT).split("@", 2)[0];
		var competency = competency(name);
		if (competency.isEmpty()) return false;
		jdbc.sql("""
				insert into telegram_group_notice_prompts(source_update_id,bot_id,chat_id,thread_key,actor_id,competency_id,expires_at)
				values (:update,:bot,:chat,:thread,:actor,:competency,clock_timestamp()+interval '10 minutes')
				""").param("update", updateId).param("bot", bot).param("chat", group.chatId()).param("thread", thread)
				.param("actor", group.userId()).param("competency", competency.get()).update();
		return true;
	}

	static String title(JsonNode message) {
		var text = message.path("text").asText().strip();
		return text.regionMatches(true, 0, "/checkin ", 0, 9) ? text.substring(9).strip() : text;
	}

	boolean titleAllowed(String bot, Source source, JsonNode message) {
		var title = title(message);
		if (title.isBlank() || title.length() > 200) return false;
		if (message.path("text").asText().strip().regionMatches(true, 0, "/checkin ", 0, 9)) return true;
		return prompt(bot, source, false);
	}

	boolean createCheckin(String bot, Source source, JsonNode message, String id) {
		if (!titleAllowed(bot, source, message)) return false;
		if (!message.path("text").asText().strip().regionMatches(true, 0, "/checkin ", 0, 9)
				&& !prompt(bot, source, true)) return false;
		jdbc.sql("""
				insert into telegram_group_checkins(id,bot_id,chat_id,message_thread_id,actor_id,title)
				values (:id,:bot,:chat,:thread,:actor,:title)
				""").param("id", id).param("bot", bot).param("chat", source.chatId())
				.param("thread", source.threadId(), java.sql.Types.BIGINT)
				.param("actor", source.userId()).param("title", title(message)).update();
		return true;
	}

	private boolean prompt(String bot, Source source, boolean consume) {
		var predicate = "where bot_id=:bot and chat_id=:chat and thread_key=:thread and actor_id=:actor and expires_at>clock_timestamp()";
		var query = jdbc.sql((consume ? "delete from telegram_group_checkin_prompts " + predicate + " returning 1"
				: "select 1 from telegram_group_checkin_prompts " + predicate))
				.param("bot", bot).param("chat", source.chatId())
				.param("thread", source.threadId() == null ? 0L : source.threadId()).param("actor", source.userId());
		return query.query(Integer.class).optional().isPresent();
	}

	void updateCheckinPrompt(String bot, Source source, String command, String updateId) {
		long thread = source.threadId() == null ? 0 : source.threadId();
		if ("checkin".equals(command)) {
			jdbc.sql("""
					insert into telegram_group_checkin_prompts(bot_id,chat_id,thread_key,actor_id,source_update_id,expires_at)
					values (:bot,:chat,:thread,:actor,:update,clock_timestamp()+interval '10 minutes')
					on conflict (bot_id,chat_id,thread_key,actor_id) do update
					set source_update_id=excluded.source_update_id,expires_at=excluded.expires_at
					""").param("bot", bot).param("chat", source.chatId()).param("thread", thread)
					.param("actor", source.userId()).param("update", updateId).update();
		} else if ("cancel".equals(command) || "notice_prompt".equals(command)) {
			jdbc.sql("""
					delete from telegram_group_checkin_prompts
					where bot_id=:bot and chat_id=:chat and thread_key=:thread and actor_id=:actor
					""").param("bot", bot).param("chat", source.chatId()).param("thread", thread)
					.param("actor", source.userId()).update();
		}
	}

	boolean applyBinding(String bot, Source source, String command) {
		boolean team = "bindteamchat".equals(command);
		if (!team && !"bindimportant".equals(command)) return true;
		jdbc.sql("select pg_advisory_xact_lock(hashtextextended('telegram_group_binding:'||:bot,0))")
				.param("bot", bot).query((row, index) -> true).single();
		if (!team && jdbc.sql("""
				select exists(select 1 from chat_bindings where bot_id=:bot and type='team' and chat_id<>:chat)
				""").param("bot", bot).param("chat", source.chatId()).query(Boolean.class).single()) return false;
		if (team) jdbc.sql("delete from chat_bindings where bot_id=:bot and type in ('team','important') and chat_id<>:chat")
				.param("bot", bot).param("chat", source.chatId()).update();
		upsert(bot, source.chatId(), "team", null);
		if (!team) upsert(bot, source.chatId(), "important", source.threadId());
		return true;
	}

	private void upsert(String bot, long chat, String type, Long thread) {
		jdbc.sql("""
				insert into chat_bindings(id,bot_id,chat_id,type,important_thread_id)
				values (:id,:bot,:chat,:type,:thread)
				on conflict(bot_id,chat_id,type) do update set important_thread_id=excluded.important_thread_id
				""").param("id", "binding_" + java.util.UUID.randomUUID()).param("bot", bot)
				.param("chat", chat).param("type", type).param("thread", thread, java.sql.Types.BIGINT).update();
	}

	private static boolean integer(JsonNode node) {
		return node.isIntegralNumber() && node.canConvertToLong();
	}

	private static boolean positive(JsonNode node) {
		return integer(node) && node.longValue() > 0;
	}

	record Source(String userId, long senderId, long chatId, Long threadId) {}
}
