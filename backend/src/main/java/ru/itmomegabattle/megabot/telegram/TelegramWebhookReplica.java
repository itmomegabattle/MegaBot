package ru.itmomegabattle.megabot.telegram;

import java.util.Properties;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.stereotype.Component;
import ru.itmomegabattle.megabot.common.ApiException;
import tools.jackson.databind.ObjectMapper;

@Component
class TelegramWebhookReplica {
	private final JdbcClient replica;
	private final ObjectMapper json;

	TelegramWebhookReplica(ObjectMapper json,
			@Value("${megabot.telegram.webhook-replica-url:}") String url,
			@Value("${megabot.telegram.webhook-replica-username:}") String username,
			@Value("${megabot.telegram.webhook-replica-password:}") String password) {
		this.json = json;
		if (url.isBlank()) {
			replica = null;
			return;
		}
		if (!url.startsWith("jdbc:postgresql://")) throw new IllegalStateException("Expected a PostgreSQL replica URL");
		var source = new DriverManagerDataSource(url, username, password);
		var properties = new Properties();
		properties.setProperty("connectTimeout", "2");
		properties.setProperty("socketTimeout", "2");
		source.setConnectionProperties(properties);
		replica = JdbcClient.create(source);
	}

	void require(String botId, byte[] payload) {
		if (replica != null) require(botId, TelegramInbox.parseUpdate(json, botId, payload).path("update_id").longValue());
	}

	void require(String botId, long updateId) {
		if (replica == null) return;
		boolean present = replica.sql("""
				select pg_is_in_recovery() and exists (
					select 1 from telegram_inbox where bot_id=:bot and update_id=:update
				)
				""").param("bot", botId).param("update", updateId).query(Boolean.class).single();
		if (!present) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "telegram_replica_unconfirmed",
				"Реплика ещё не подтвердила приём Telegram update");
	}
}
