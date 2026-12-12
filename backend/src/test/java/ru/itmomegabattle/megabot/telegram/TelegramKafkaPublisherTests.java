package ru.itmomegabattle.megabot.telegram;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.when;

import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import org.apache.kafka.common.errors.TimeoutException;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import ru.itmomegabattle.megabot.common.ApiException;
import tools.jackson.databind.ObjectMapper;

class TelegramKafkaPublisherTests {
	@Test
	@SuppressWarnings("unchecked")
	void deniedCommandDoesNotPublishAndMissingBrokerAckFailsIntake() {
		var kafka = (KafkaTemplate<String, String>) mock(KafkaTemplate.class);
		var admission = mock(TelegramKafkaAdmission.class);
		var inbox = mock(TelegramInbox.class);
		var publisher = new TelegramKafkaPublisher(kafka, new ObjectMapper(), admission, mock(TelegramGroupAccess.class), inbox, "commands");
		byte[] payload = "{\"update_id\":1}".getBytes(java.nio.charset.StandardCharsets.UTF_8);

		publisher.publish("123", payload);
		verifyNoInteractions(kafka, inbox);

		when(admission.allowsPrivateCommand(eq("123"), any())).thenReturn(true);
		when(kafka.send(eq("commands"), eq("123:unscoped"), any()))
				.thenReturn(CompletableFuture.failedFuture(new TimeoutException("broker unavailable")));
		org.assertj.core.api.Assertions.assertThatThrownBy(() -> publisher.publish("123", payload))
				.isInstanceOfSatisfying(ApiException.class, error -> {
					org.assertj.core.api.Assertions.assertThat(error.status().value()).isEqualTo(503);
					org.assertj.core.api.Assertions.assertThat(error.code()).isEqualTo("telegram_kafka_unavailable");
				});
		var order = inOrder(inbox, kafka);
		order.verify(inbox).accept("123", payload);
		order.verify(kafka).send(eq("commands"), eq("123:unscoped"), any());
	}

	@Test
	@SuppressWarnings("unchecked")
	void failedInboxWritePreventsPublication() {
		var kafka = (KafkaTemplate<String, String>) mock(KafkaTemplate.class);
		var admission = mock(TelegramKafkaAdmission.class);
		var inbox = mock(TelegramInbox.class);
		var publisher = new TelegramKafkaPublisher(kafka, new ObjectMapper(), admission,
				mock(TelegramGroupAccess.class), inbox, "commands");
		var payload = "{\"update_id\":1}".getBytes(StandardCharsets.UTF_8);
		when(admission.allowsPrivateCommand(eq("123"), any())).thenReturn(true);
		when(inbox.accept("123", payload)).thenThrow(new DataAccessResourceFailureException("fixture"));

		org.assertj.core.api.Assertions.assertThatThrownBy(() -> publisher.publish("123", payload))
				.isInstanceOf(DataAccessResourceFailureException.class);
		verifyNoInteractions(kafka);
	}
	@Test
	void brokerWithoutKafkaProtocolDoesNotAcknowledgeIntake() throws Exception {
		// Reserve a loopback port with no Kafka service, without touching another broker.
		try (var socket = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))) {
			var factory = new DefaultKafkaProducerFactory<String, String>(Map.of(
					"bootstrap.servers", "127.0.0.1:" + socket.getLocalPort(), "max.block.ms", 750),
					new StringSerializer(), new StringSerializer());
			try {
				var admission = mock(TelegramKafkaAdmission.class);
				when(admission.allowsPrivateCommand(eq("123"), any())).thenReturn(true);
				var publisher = new TelegramKafkaPublisher(new KafkaTemplate<>(factory), new ObjectMapper(), admission,
						mock(TelegramGroupAccess.class), mock(TelegramInbox.class), "commands");
				byte[] payload = "{\"update_id\":1}".getBytes(StandardCharsets.UTF_8);
				org.assertj.core.api.Assertions.assertThatThrownBy(() -> publisher.publish("123", payload))
						.isInstanceOfSatisfying(ApiException.class, error ->
								org.assertj.core.api.Assertions.assertThat(error.status().value()).isEqualTo(503));
			} finally {
				factory.destroy();
			}
		}
	}
}
