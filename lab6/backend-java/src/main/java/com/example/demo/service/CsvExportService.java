package com.example.demo.service;

import com.example.demo.repository.StudentRepository;
import jakarta.persistence.EntityManager;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@Service
public class CsvExportService {
    private final StudentRepository students;
    private final EntityManager entities;
    private final ObjectMapper json;

    public CsvExportService(StudentRepository students, EntityManager entities, ObjectMapper json) {
        this.students = students;
        this.entities = entities;
        this.json = json;
    }

    @Transactional(readOnly = true)
    public void writeSnapshot(OutputStream output) throws IOException {
        int cursor = Integer.MIN_VALUE;
        var size = PageRequest.of(0, 500);
        while (true) {
            var page = students.findByIsuGreaterThanOrderByIsuAsc(cursor, size);
            if (page.isEmpty()) break;
            for (var student : page) {
                output.write(json.writeValueAsString(student).getBytes(StandardCharsets.UTF_8));
                output.write('\n');
            }
            cursor = page.getLast().getIsu();
            entities.clear();
            output.flush();
            if (page.size() < size.getPageSize()) break;
        }
        output.write("{\"end\":true}\n".getBytes(StandardCharsets.UTF_8));
    }
}
