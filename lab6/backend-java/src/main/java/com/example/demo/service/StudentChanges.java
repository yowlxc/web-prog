package com.example.demo.service;

import com.example.demo.model.Student;
import com.example.demo.model.User;
import com.example.demo.repository.UserRepository;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

@Service
public class StudentChanges {
    private final JdbcTemplate db;
    private final UserRepository users;

    public StudentChanges(JdbcTemplate db, UserRepository users) {
        this.db = db;
        this.users = users;
    }

    // SQLite acquires its write lock before any reads in a student write transaction.
    public void lock() {
        db.update("UPDATE lab_guard SET checkpoint = checkpoint WHERE id = 1");
    }

    public long lastRevision(int isu) {
        return db.queryForObject("SELECT COALESCE(MAX(seq),0) FROM lab_outbox WHERE isu=?", Long.class, isu);
    }

    public User actor() {
        String subject = SecurityContextHolder.getContext().getAuthentication().getName();
        return users.findById(Long.valueOf(subject)).filter(user -> user.getRole() == com.example.demo.model.Role.ADMIN)
                .orElseThrow(() -> new org.springframework.security.access.AccessDeniedException("Требуется роль ADMIN"));
    }

    public void record(String type, int isu, User actor, UUID job, String description) {
        db.update("""
                INSERT INTO lab_outbox (event_id,event_type,isu,occurred_at,admin_id,admin_name,source,job_id,description)
                VALUES (?,?,?,?,?,?,?,?,?)
                """, UUID.randomUUID().toString(), type, isu, Instant.now().toString(),
                actor.getId(), actor.getName(), job == null ? "manual" : "csv",
                job == null ? null : job.toString(), description);
    }

    public static List<String> differences(Student before, Student after) {
        List<String> fields = new ArrayList<>();
        if (!Objects.equals(before.getFio(), after.getFio())) fields.add("ФИО");
        if (!Objects.equals(before.getGroup(), after.getGroup())) fields.add("группа");
        if (!Objects.equals(before.getDormNumber(), after.getDormNumber())) fields.add("общежитие");
        if (!Objects.equals(before.getRoomNumber(), after.getRoomNumber())) fields.add("комната");
        if (!Objects.equals(before.getDateInDorm(), after.getDateInDorm())) fields.add("дата заселения");
        if (!Objects.equals(before.getIsForeign(), after.getIsForeign())) fields.add("иностранный студент");
        if (!Objects.equals(before.getNotes(), after.getNotes())) fields.add("примечания");
        return fields;
    }
}
