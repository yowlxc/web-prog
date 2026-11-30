package com.example.demo.controller;

import com.example.demo.model.Role;
import com.example.demo.service.StudentChanges;
import com.example.demo.service.CsvExportService;
import com.example.demo.service.CsvImportService;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/internal/admin")
public class AdminIntegrationController {
    private final StudentChanges changes;
    private final CsvImportService imports;
    private final CsvExportService exports;

    public AdminIntegrationController(StudentChanges changes, CsvImportService imports, CsvExportService exports) {
        this.changes = changes;
        this.imports = imports;
        this.exports = exports;
    }

    @GetMapping("/identity")
    public Identity identity(@AuthenticationPrincipal Jwt jwt) {
        var user = changes.actor();
        if (user.getRole() != Role.ADMIN) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        return new Identity(user.getId(), user.getRole(), jwt.getExpiresAt());
    }

    @PostMapping("/imports/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void begin(@PathVariable UUID id, @RequestBody Start request) {
        imports.begin(id, request.priority());
    }

    @PostMapping("/imports/{id}/apply")
    public CsvImportService.Result apply(@PathVariable UUID id, @RequestBody List<CsvImportService.Row> rows) {
        return imports.apply(id, rows);
    }

    @GetMapping("/export")
    public void export(HttpServletResponse response) throws IOException {
        response.setContentType("application/x-ndjson");
        exports.writeSnapshot(response.getOutputStream());
    }

    public record Start(boolean priority) {}
    public record Identity(long id, Role role, Instant expiresAt) {}
}
