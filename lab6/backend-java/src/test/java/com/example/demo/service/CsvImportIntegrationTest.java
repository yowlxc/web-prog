package com.example.demo.service;

import com.example.demo.model.Role;
import com.example.demo.model.Student;
import com.example.demo.model.User;
import com.example.demo.dto.StudentPatch;
import com.example.demo.repository.UserRepository;
import com.example.demo.repository.StudentRepository;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.web.server.ResponseStatusException;

import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.doAnswer;

@org.springframework.test.annotation.DirtiesContext
@SpringBootTest
class CsvImportIntegrationTest {
    @TempDir
    static Path directory;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> "jdbc:sqlite:" + directory.resolve("import.sqlite"));
    }

    @Autowired CsvImportService imports;
    @Autowired StudentService students;
    @MockitoSpyBean StudentChanges changes;
    @Autowired UserRepository users;
    @Autowired JdbcTemplate db;
    private long admin;
    private long other;

    @BeforeEach
    void reset() {
        db.update("DELETE FROM students");
        db.update("DELETE FROM lab_import");
        db.update("DELETE FROM lab_outbox");
        admin = admin("First");
        other = admin("Second");
    }

    @Test
    void validatesEntireFileAndAppliesBothModesIdempotently() {
        as(admin, () -> students.createStudent(student(100001, 101)));
        UUID skip = start(admin, false);
        var a = apply(admin, skip, row(2, 100001, 102), row(3, 100002, 103), row(4, 100002, 103));
        assertEquals(new CsvImportService.Result(1, 0, 2, List.of()), a);
        assertEquals(101, room(100001));

        UUID priority = start(admin, true);
        var b = apply(admin, priority, row(2, 100001, 104), row(3, 100003, 105));
        assertEquals(new CsvImportService.Result(1, 1, 0, List.of()), b);
        assertEquals(104, room(100001));
        assertEquals(105, room(100003));
        int events = outbox();
        assertEquals(b, apply(admin, priority, row(2, 100001, 999)));
        assertEquals(104, room(100001));
        assertEquals(events, outbox());
        assertEquals(404, assertThrows(ResponseStatusException.class,
                () -> apply(other, priority, row(2, 100001, 999))).getStatusCode().value());

        UUID invalid = start(admin, true);
        var failure = assertThrows(ResponseStatusException.class, () ->
                apply(admin, invalid, row(2, 100001, 106), row(3, 100004, 106), row(4, 100005, 0)));
        assertEquals(422, failure.getStatusCode().value());
        assertTrue(failure.getReason().contains("строка 4 (ИСУ 100005)"));
        assertEquals(104, room(100001));
        assertTrue(students.getStudentByIsu(100004).isEmpty());
        assertEquals(events, outbox());

        var duplicate = assertThrows(ResponseStatusException.class, () ->
                apply(admin, invalid, row(2, 100004, 106), row(3, 100004, 107)));
        assertTrue(duplicate.getReason().contains("строка 3 (ИСУ 100004)"));
        assertTrue(duplicate.getReason().contains("строке 2"));
        assertTrue(students.getStudentByIsu(100004).isEmpty());
    }

    @Test
    void skipsUpdatedCreatedDeletedAndRecreatedIsusAfterStart() {
        for (int id : List.of(200001, 200003, 200004)) as(admin, () -> students.createStudent(student(id, 101)));
        UUID job = start(admin, true);
        as(other, () -> {
            students.updateStudent(200001, patch(201));
            students.createStudent(student(200002, 202));
            students.deleteStudent(200003);
            students.deleteStudent(200004);
            students.createStudent(student(200004, 204));
            return null;
        });

        var result = apply(admin, job, row(2, 200001, 301), row(3, 200002, 302),
                row(4, 200003, 303), row(5, 200004, 304), row(6, 200005, 305));
        assertEquals(new CsvImportService.Result(1, 0, 0, List.of(200001, 200002, 200003, 200004)), result);
        assertEquals(201, room(200001));
        assertEquals(202, room(200002));
        assertTrue(students.getStudentByIsu(200003).isEmpty());
        assertEquals(204, room(200004));
        assertEquals(305, room(200005));
    }

    @Test
    void racingEditCannotInterleaveBetweenRevisionCheckAndImportWrite() throws Exception {
        int isu = 300001;
        as(admin, () -> students.createStudent(student(isu, 101)));
        UUID job = start(admin, true);
        CountDownLatch checked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch editAttempted = new CountDownLatch(1);
        doAnswer(invocation -> {
            long revision = (long) invocation.callRealMethod();
            if (Thread.currentThread().getName().equals("test-import")) {
                checked.countDown();
                assertTrue(release.await(10, TimeUnit.SECONDS));
            }
            return revision;
        }).when(changes).lastRevision(isu);

        try (var executor = Executors.newFixedThreadPool(2)) {
            var apply = executor.submit(() -> {
                Thread.currentThread().setName("test-import");
                return apply(admin, job, row(2, isu, 302));
            });
            try {
                assertTrue(checked.await(10, TimeUnit.SECONDS));
                var edit = executor.submit(() -> as(other, () -> {
                    editAttempted.countDown();
                    return students.updateStudent(isu, patch(402));
                }));
                assertTrue(editAttempted.await(10, TimeUnit.SECONDS));
                assertFalse(edit.isDone());
                release.countDown();
                assertEquals(1, apply.get(10, TimeUnit.SECONDS).updated());
                assertEquals(402, edit.get(10, TimeUnit.SECONDS).getRoomNumber());
                assertEquals(402, room(isu));
                assertEquals(List.of("manual", "csv", "manual"), db.queryForList(
                        "SELECT source FROM lab_outbox WHERE isu=? ORDER BY seq", String.class, isu));
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void outboxRetainsAndRetriesUnacknowledgedEventsInOrder() throws Exception {
        as(admin, () -> students.createStudent(student(400001, 101)));
        as(admin, () -> students.updateStudent(400001, patch(102)));
        AtomicInteger responses = new AtomicInteger(503);
        AtomicInteger requests = new AtomicInteger();
        HttpServer node = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        node.createContext("/internal/events", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                requests.incrementAndGet();
                exchange.sendResponseHeaders(responses.get(), -1);
            }
        });
        String url = "http://127.0.0.1:" + node.getAddress().getPort();
        var sender = new OutboxSender(db, url, "ephemeral-test-value");
        try {
            node.start();
            sender.deliver();
            assertEquals(1, requests.get());
            assertEquals(2, pending());

            responses.set(204);
            sender.deliver();
            assertEquals(3, requests.get());
            assertEquals(0, pending());
            assertEquals(2, outbox());
        } finally {
            node.stop(0);
        }
    }

    @Test
    void unexpectedDatabaseWriteFailureRollsBackStudentsAndEvents() {
        UUID job = start(admin, false);
        db.execute("""
                CREATE TRIGGER reject_test_student BEFORE INSERT ON students
                WHEN NEW.isu=500002 BEGIN SELECT RAISE(FAIL, 'test write failure'); END
                """);
        try {
            assertThrows(RuntimeException.class, () -> apply(admin, job, row(2, 500001, 101), row(3, 500002, 102)));
            assertTrue(students.getStudentByIsu(500001).isEmpty());
            assertEquals(0, outbox());
        } finally {
            db.execute("DROP TRIGGER reject_test_student");
        }
        assertEquals(2, apply(admin, job, row(2, 500001, 101), row(3, 500002, 102)).added());
    }

    private long admin(String name) {
        String email = name.toLowerCase() + "@example.test";
        return users.findByEmail(email).map(User::getId).orElseGet(() -> {
            User user = new User();
            user.setEmail(email);
            user.setName(name);
            user.setRole(Role.ADMIN);
            user.setPasswordHash("unused");
            return users.save(user).getId();
        });
    }

    private static <T> T as(long owner, Supplier<T> action) {
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(String.valueOf(owner), null, List.of()));
        try {
            return action.get();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private UUID start(long owner, boolean priority) {
        UUID job = UUID.randomUUID();
        as(owner, () -> {
            imports.begin(job, priority);
            return null;
        });
        return job;
    }

    private CsvImportService.Result apply(long owner, UUID job, CsvImportService.Row... rows) {
        return as(owner, () -> imports.apply(job, List.of(rows)));
    }

    private int room(int isu) { return students.getStudentByIsu(isu).orElseThrow().getRoomNumber(); }
    private int outbox() { return db.queryForObject("SELECT COUNT(*) FROM lab_outbox", Integer.class); }
    private int pending() { return db.queryForObject("SELECT COUNT(*) FROM lab_outbox WHERE delivered=0", Integer.class); }

    private static StudentPatch patch(int room) { return new StudentPatch(null, null, null, room, null, null, null); }

    private static CsvImportService.Row row(int line, int isu, int room) {
        return new CsvImportService.Row(line, student(isu, room));
    }

    private static Student student(int isu, int room) {
        Student s = new Student();
        s.setIsu(isu);
        s.setFio("Иванов Иван");
        s.setGroup("P1234");
        s.setDormNumber(1);
        s.setRoomNumber(room);
        s.setDateInDorm(LocalDate.of(2024, 9, 1));
        return s;
    }
}
