package com.example.demo.service;

import com.example.demo.model.Student;
import com.example.demo.model.User;
import com.example.demo.repository.StudentRepository;
import jakarta.validation.Validator;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import static org.springframework.http.HttpStatus.*;

@Service
public class CsvImportService {
    public static final int MAX_ROWS = 10000;
    private final JdbcTemplate db;
    private final StudentRepository students;
    private final StudentChanges changes;
    private final Validator validator;

    public CsvImportService(JdbcTemplate db, StudentRepository students, StudentChanges changes, Validator validator) {
        this.db = db;
        this.students = students;
        this.changes = changes;
        this.validator = validator;
    }

    @Transactional
    public void begin(UUID id, boolean priority) {
        changes.lock();
        User actor = changes.actor();
        db.update("""
                INSERT INTO lab_import (job_id,owner,boundary,priority)
                SELECT ?,?,COALESCE(MAX(seq),0),? FROM lab_outbox WHERE 1
                ON CONFLICT(job_id) DO NOTHING
                """,
                id.toString(), actor.getId(), priority ? 1 : 0);
        Job job = job(id, actor.getId());
        if (job.priority() != priority) {
            throw new ResponseStatusException(CONFLICT, "Режим задания уже зафиксирован");
        }
    }

    @Transactional
    public Result apply(UUID id, List<Row> rows) {
        changes.lock();
        User actor = changes.actor();
        Job job = job(id, actor.getId());
        if (job.result() != null) return job.result();
        var unique = validate(rows);

        int added = 0;
        int updated = 0;
        int skipped = rows.size() - unique.size();
        List<Integer> conflicts = new ArrayList<>();
        for (Row row : unique.values()) {
            Student incoming = row.student();
            int isu = incoming.getIsu();
            if (changes.lastRevision(isu) > job.boundary()) {
                conflicts.add(isu);
                continue;
            }

            Student current = students.findById(isu).orElse(null);
            if (current == null) {
                students.save(incoming);
                changes.record("student.created", isu, actor, id, "Студент добавлен");
                added++;
            } else if (job.priority()) {
                var fields = StudentChanges.differences(current, incoming);
                if (fields.isEmpty()) {
                    skipped++;
                    continue;
                }
                students.save(incoming);
                changes.record("student.updated", isu, actor, id, "Изменены поля: " + String.join(", ", fields));
                updated++;
            } else {
                skipped++;
            }
        }
        students.flush();
        db.update("UPDATE lab_import SET added=?,updated=?,skipped=?,conflicts=? WHERE job_id=?",
                added, updated, skipped, conflicts.stream().map(String::valueOf).collect(Collectors.joining(",")), id.toString());
        return new Result(added, updated, skipped, conflicts);
    }

    private LinkedHashMap<Integer, Row> validate(List<Row> rows) {
        if (rows == null || rows.size() > MAX_ROWS) {
            throw new ResponseStatusException(UNPROCESSABLE_ENTITY, "Конфликт данных: максимум " + MAX_ROWS + " записей");
        }
        var unique = new LinkedHashMap<Integer, Row>();
        for (Row row : rows) {
            if (row == null || row.student() == null) {
                throw new ResponseStatusException(UNPROCESSABLE_ENTITY, "Конфликт данных: отсутствует запись студента");
            }
            Student s = row.student();
            var violations = validator.validate(s);
            if (s.getGroup() == null || s.getGroup().isEmpty()) throw invalid(row, "обязательное поле group");
            if (!violations.isEmpty()) {
                String details = violations.stream().map(v -> v.getPropertyPath() + ": " + v.getMessage())
                        .sorted().collect(Collectors.joining("; "));
                throw invalid(row, details);
            }
            if (s.getNotes() == null) s.setNotes("");
            Row first = unique.putIfAbsent(s.getIsu(), row);
            if (first != null && !StudentChanges.differences(first.student(), s).isEmpty()) {
                throw invalid(row, "отличается от записи в строке " + first.line());
            }
        }
        return unique;
    }

    private ResponseStatusException invalid(Row row, String reason) {
        return new ResponseStatusException(UNPROCESSABLE_ENTITY, "Конфликт данных: строка " + row.line()
                + " (ИСУ " + row.student().getIsu() + "): " + reason);
    }

    private Job job(UUID id, long owner) {
        return db.query("""
                SELECT boundary,priority,added,updated,skipped,conflicts FROM lab_import WHERE job_id=? AND owner=?
                """, (rs, row) -> {
            String conflicts = rs.getString(6);
            Result result = conflicts == null ? null : new Result(rs.getInt(3), rs.getInt(4), rs.getInt(5),
                    conflicts.isEmpty() ? List.of() : Arrays.stream(conflicts.split(",")).map(Integer::valueOf).toList());
            return new Job(rs.getLong(1), rs.getBoolean(2), result);
        }, id.toString(), owner).stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(NOT_FOUND, "Задание не найдено"));
    }

    private record Job(long boundary, boolean priority, Result result) {}
    public record Row(int line, Student student) {}
    public record Result(int added, int updated, int skipped, List<Integer> conflicts) {}
}
