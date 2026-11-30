package com.example.demo.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.http.client.JdkClientHttpRequestFactory;

import java.net.http.HttpClient;
import java.time.Duration;

@Service
public class OutboxSender {
    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(OutboxSender.class);
    private boolean deliveryInterrupted;
    private final JdbcTemplate db;
    private final RestClient node;
    private final String secret;

    public OutboxSender(JdbcTemplate db, @Value("${NODE_URL:http://node:3001}") String url,
                        @Value("${INTERNAL_SECRET:}") String secret) {
        this.db = db;
        this.secret = secret;
        var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(2)).version(HttpClient.Version.HTTP_1_1).build());
        factory.setReadTimeout(Duration.ofSeconds(3));
        node = RestClient.builder().baseUrl(url).requestFactory(factory).build();
    }

    @Scheduled(fixedDelay = 1000)
    public void deliver() {
        if (secret.isBlank()) return;
        var events = db.query("""
                SELECT seq,event_id,event_type,isu,occurred_at,admin_id,admin_name,source,job_id,description
                FROM lab_outbox WHERE delivered = 0 ORDER BY seq LIMIT 200
                """, (row, index) -> new Event(row.getLong(1), row.getString(2), row.getString(3),
                row.getInt(4), row.getString(5), row.getLong(6), row.getString(7),
                row.getString(8), row.getString(9), row.getString(10)));
        for (Event event : events) {
            try {
                node.post().uri("/internal/events").header("X-Internal-Secret", secret)
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON).body(event).retrieve().toBodilessEntity();
            } catch (RestClientException unavailable) {
                if (!deliveryInterrupted) {
                    LOG.warn("Доставка событий приостановлена: {}", unavailable instanceof org.springframework.web.client.RestClientResponseException response
                            ? response.getStatusCode() : unavailable.getClass().getSimpleName());
                }
                deliveryInterrupted = true;
                return;
            }
            deliveryInterrupted = false;
            db.update("UPDATE lab_outbox SET delivered=1 WHERE seq=?", event.sequence());
        }
    }

    public record Event(long sequence, String eventId, String type, int isu, String occurredAt,
                        long adminId, String adminName, String source, String jobId, String description) {}
}
