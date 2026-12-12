package ru.itmomegabattle.megabot.compatibility;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

final class GoogleSheetsWebhookSignature {
	private static final long WINDOW_MILLIS = 300_000;

	private GoogleSheetsWebhookSignature() {}

	static boolean valid(String secret, String timestamp, byte[] body, String signature, Instant now) {
		if (secret.isBlank() || timestamp == null || !timestamp.matches("[0-9]{1,16}")
				|| signature == null || !signature.matches("[0-9a-fA-F]{64}")) return false;
		long issued = Long.parseLong(timestamp);
		long current = now.toEpochMilli();
		if (issued < current - WINDOW_MILLIS || issued > current + WINDOW_MILLIS) return false;
		try {
			var hmac = Mac.getInstance("HmacSHA256");
			hmac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
			hmac.update((timestamp + ".").getBytes(StandardCharsets.US_ASCII));
			return MessageDigest.isEqual(hmac.doFinal(body), HexFormat.of().parseHex(signature));
		} catch (GeneralSecurityException unavailable) {
			throw new IllegalStateException("Google Sheets HMAC unavailable", unavailable);
		}
	}
}
