package ru.itmomegabattle.megabot.compatibility;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.time.Clock;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;
import tools.jackson.databind.ObjectMapper;

final class GoogleServiceAccountToken {
	private static final URI ENDPOINT = URI.create("https://oauth2.googleapis.com/token");
	private static final Base64.Encoder URL_BASE64 = Base64.getUrlEncoder().withoutPadding();
	private final HttpClient http;
	private final ObjectMapper json;
	private final Path credentials;
	private final Clock clock;
	private final String scope;
	private String token;
	private long expiresAt;

	GoogleServiceAccountToken(HttpClient http, ObjectMapper json, Path credentials, Clock clock, String scope) {
		this.http = http;
		this.json = json;
		this.credentials = credentials;
		this.clock = clock;
		this.scope = scope;
	}

	synchronized String get() {
		long now = clock.instant().getEpochSecond();
		if (token != null && expiresAt > now + 60) return token;
		try {
			var account = json.readTree(Files.readString(credentials));
			var email = account.path("client_email").asText();
			if (email.isBlank()) throw new IllegalStateException("sheets_service_account_email_missing");
			var key = account.path("private_key").asText().replace("-----BEGIN PRIVATE KEY-----", "")
					.replace("-----END PRIVATE KEY-----", "").replaceAll("\\s", "");
			var signer = Signature.getInstance("SHA256withRSA");
			signer.initSign(KeyFactory.getInstance("RSA").generatePrivate(
					new PKCS8EncodedKeySpec(Base64.getDecoder().decode(key))));
			var claims = json.writeValueAsBytes(Map.of("iss", email, "aud", ENDPOINT.toString(),
					"scope", scope, "iat", now, "exp", now + 3600));
			var unsigned = URL_BASE64.encodeToString("{\"alg\":\"RS256\",\"typ\":\"JWT\"}".getBytes(StandardCharsets.US_ASCII))
					+ "." + URL_BASE64.encodeToString(claims);
			signer.update(unsigned.getBytes(StandardCharsets.US_ASCII));
			var assertion = unsigned + "." + URL_BASE64.encodeToString(signer.sign());
			var response = http.send(HttpRequest.newBuilder(ENDPOINT).timeout(Duration.ofSeconds(15))
					.header("Content-Type", "application/x-www-form-urlencoded")
					.POST(HttpRequest.BodyPublishers.ofString(
							"grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + assertion))
					.build(), HttpResponse.BodyHandlers.ofString());
			if (response.statusCode() != 200) throw new IllegalStateException("sheets_token_http_" + response.statusCode());
			var body = json.readTree(response.body());
			var accessToken = body.path("access_token").asText();
			long lifetime = body.path("expires_in").asLong();
			if (accessToken.isBlank() || lifetime <= 0) throw new IllegalStateException("invalid_sheets_token_response");
			token = accessToken;
			expiresAt = now + Math.min(lifetime, 3600);
			return token;
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException("sheets_token_interrupted");
		} catch (IOException | GeneralSecurityException failed) {
			throw new IllegalStateException("sheets_token_failed");
		}
	}
}
