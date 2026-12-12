package ru.itmomegabattle.megabot.telegram;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.listener.CommonContainerStoppingErrorHandler;
import org.springframework.kafka.listener.CommonErrorHandler;
import org.springframework.scheduling.annotation.EnableScheduling;

@Configuration(proxyBeanMethods = false)
@EnableScheduling
@ConditionalOnProperty(name = "megabot.telegram.incoming-mode", havingValue = "kafka-slot")
class TelegramKafkaConfiguration {
	@Bean
	CommonErrorHandler telegramKafkaErrorHandler() {
		return new CommonContainerStoppingErrorHandler();
	}
}
