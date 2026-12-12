package ru.itmomegabattle.megabot.compatibility;

import java.net.URI;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class LegacyGoogleSheetsLinksController {
	private final String availabilityId;
	private final String availabilityTab;
	private final String databaseId;
	private final String taskLogTab;

	LegacyGoogleSheetsLinksController(
			@Value("${GOOGLE_SHEETS_SPREADSHEET_ID:}") String availabilityId,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_ID:}") String availabilityTab,
			@Value("${GOOGLE_SHEETS_DATABASE_SPREADSHEET_ID:}") String databaseId,
			@Value("${MEGABOT_GOOGLE_SHEETS_TASK_LOG_GID:}") String taskLogTab) {
		this.availabilityId = availabilityId.strip();
		this.availabilityTab = availabilityTab.strip();
		this.databaseId = databaseId.strip();
		this.taskLogTab = taskLogTab.strip();
	}

	@GetMapping("/api/integrations/google-sheets/availability")
	@PreAuthorize("hasAnyRole('ADMIN','ORGANIZER')")
	ResponseEntity<Void> availability() {
		return redirect(availabilityId, availabilityTab, false);
	}

	@GetMapping("/api/integrations/google-sheets/task-log")
	@PreAuthorize("hasRole('ADMIN')")
	ResponseEntity<Void> taskLog() {
		return redirect(databaseId, taskLogTab, true);
	}

	private static ResponseEntity<Void> redirect(String spreadsheet, String tab, boolean tabRequired) {
		if (!spreadsheet.matches("[A-Za-z0-9_-]+") || (tabRequired || !tab.isEmpty()) && !tab.matches("[0-9]+")) {
			return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).build();
		}
		var fragment = tab.isEmpty() ? "" : "#gid=" + tab;
		return ResponseEntity.status(HttpStatus.FOUND)
				.location(URI.create("https://docs.google.com/spreadsheets/d/" + spreadsheet + "/edit" + fragment)).build();
	}
}
