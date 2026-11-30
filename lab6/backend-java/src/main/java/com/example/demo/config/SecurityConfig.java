package com.example.demo.config;

import com.example.demo.repository.RefreshTokenRepository;
import com.example.demo.repository.UserRepository;
import jakarta.servlet.DispatcherType;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.server.resource.InvalidBearerTokenException;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.security.web.SecurityFilterChain;

import java.time.Instant;
import java.util.List;

@Configuration
public class SecurityConfig {
    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http, UserRepository users,
                                                   RefreshTokenRepository sessions) throws Exception {
        http
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                .requestMatchers(HttpMethod.GET, "/api/auth/session").permitAll()
                .requestMatchers(HttpMethod.POST, "/api/users", "/api/auth/email",
                    "/api/auth/refresh", "/api/auth/logout").permitAll()
                .requestMatchers("/internal/admin/**").hasRole("ADMIN")
                .requestMatchers(HttpMethod.GET, "/api/students", "/api/students/**").hasAnyRole("USER", "ADMIN")
                .requestMatchers(HttpMethod.POST, "/api/students/query").hasAnyRole("USER", "ADMIN")
                .requestMatchers("/api/students", "/api/students/**").hasRole("ADMIN")
                .anyRequest().denyAll())
            .oauth2ResourceServer(oauth2 -> oauth2.jwt(config -> config.jwtAuthenticationConverter(jwt -> {
                Instant now = Instant.now();
                long userId = Long.parseLong(jwt.getSubject());
                String session = jwt.getClaimAsString("sid");
                if (session == null || !jwt.getExpiresAt().isAfter(now)
                        || !sessions.existsBySessionIdAndUserIdAndExpiresAtAfter(session, userId, now)) {
                    throw new InvalidBearerTokenException("Сессия истекла");
                }
                var user = users.findById(userId)
                        .orElseThrow(() -> new InvalidBearerTokenException("Сессия истекла"));
                return new JwtAuthenticationToken(jwt, List.of(new SimpleGrantedAuthority("ROLE_" + user.getRole())));
            })));
        return http.build();
    }
}
