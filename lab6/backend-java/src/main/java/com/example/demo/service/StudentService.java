package com.example.demo.service;

import com.example.demo.model.Student;
import com.example.demo.dto.StudentPatch;
import com.example.demo.exception.DuplicateIsuException;
import com.example.demo.exception.BadRequestException;
import com.example.demo.repository.StudentRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import jakarta.validation.Validator;
import com.example.demo.exception.StudentNotFoundException;

import java.util.List;
import java.util.Optional;
import java.util.Comparator;
import java.text.Collator;
import java.util.Locale;
import java.time.LocalDate;

@Service
public class StudentService {

    private final StudentRepository studentRepository;
    private final StudentChanges changes;
    private final Validator validator;

    public StudentService(StudentRepository studentRepository, StudentChanges changes, Validator validator) {
        this.studentRepository = studentRepository;
        this.changes = changes;
        this.validator = validator;
    }

    public List<Student> getAllStudents(
            String sortBy, String sortDir, Integer page, Integer size) {
        return filterStudents(null, null, null, null, null, null, null,
                null, null, null,
                sortBy, sortDir, page, size);
    }

    public List<Student> filterStudents(
            Integer roomMin,
            Integer roomMax,
            String group,
            String fio,
            Integer isu,
            Integer dormNumber,
            Boolean isForeign,
            LocalDate dateFrom,
            LocalDate dateTo,
            String notes,
            String sortBy,
            String sortDir,
            Integer page,
            Integer size) {

        if (page < 0 || size < 1 || size > 1000) {
            throw new BadRequestException("page должен быть >= 0, size — от 1 до 1000");
        }
        if (!sortDir.equalsIgnoreCase("asc") && !sortDir.equalsIgnoreCase("desc")) {
            throw new BadRequestException("sortDir должен быть asc или desc");
        }
        if (roomMin != null && roomMax != null && roomMin > roomMax) {
            throw new BadRequestException("Начало диапазона комнат больше конца");
        }
        if (dateFrom != null && dateTo != null && dateFrom.isAfter(dateTo)) {
            throw new BadRequestException("Начало диапазона дат позже конца");
        }

        Collator fioCollator = Collator.getInstance(
                Locale.forLanguageTag("ru-RU")
        );
        fioCollator.setStrength(Collator.PRIMARY);
        Comparator<Student> comparator = switch (sortBy) {
            case "isu" -> Comparator.comparing(Student::getIsu);
            case "fio" -> Comparator.comparing(Student::getFio, fioCollator);
            case "group" -> Comparator.comparing(Student::getGroup);
            case "dormNumber" -> Comparator.comparing(Student::getDormNumber);
            case "roomNumber" -> Comparator.comparing(Student::getRoomNumber);
            case "dateInDorm" -> Comparator.comparing(Student::getDateInDorm);
            default -> throw new BadRequestException("Неизвестное поле сортировки: " + sortBy);
        };
        comparator = comparator.thenComparing(Student::getIsu);
        if (sortDir.equalsIgnoreCase("desc")) {
            comparator = comparator.reversed();
        }

        return studentRepository.findAll().stream()
                .filter(s -> roomMin == null || s.getRoomNumber() >= roomMin)
                .filter(s -> roomMax == null || s.getRoomNumber() <= roomMax)
                .filter(s -> group == null || s.getGroup().toLowerCase().contains(group.toLowerCase()))
                .filter(s -> fio == null || s.getFio().toLowerCase().contains(fio.toLowerCase()))
                .filter(s -> isu == null || String.valueOf(s.getIsu()).contains(String.valueOf(isu)))
                .filter(s -> dormNumber == null || String.valueOf(s.getDormNumber()).contains(String.valueOf(dormNumber)))
                .filter(s -> isForeign == null || s.getIsForeign().equals(isForeign))
                .filter(s -> dateFrom == null || !s.getDateInDorm().isBefore(dateFrom))
                .filter(s -> dateTo == null || !s.getDateInDorm().isAfter(dateTo))
                .filter(s -> notes == null || s.getNotes().toLowerCase(Locale.ROOT).contains(notes.toLowerCase(Locale.ROOT)))
                .sorted(comparator)
                .skip((long) page * size)
                .limit(size)
                .toList();
    }

    public Optional<Student> getStudentByIsu(Integer isu) {
        return studentRepository.findById(isu);
    }

    @Transactional
    public Student createStudent(Student student) {
        changes.lock();
        if (studentRepository.existsById(student.getIsu())) {
            throw new DuplicateIsuException(String.valueOf(student.getIsu()));
        }
        validate(student);
        Student saved = studentRepository.save(student);
        changes.record("student.created", student.getIsu(), changes.actor(), null, "Студент добавлен");
        return saved;
    }

    @Transactional
    public Student updateStudent(Integer isu, StudentPatch patch) {
        changes.lock();
        Student existing = studentRepository.findById(isu).orElseThrow(() -> new StudentNotFoundException(isu));
        Student merged = patch.merge(existing);
        validate(merged);
        var fields = StudentChanges.differences(existing, merged);
        if (fields.isEmpty()) return existing;
        Student saved = studentRepository.save(merged);
        changes.record("student.updated", isu, changes.actor(), null, "Изменены поля: " + String.join(", ", fields));
        return saved;
    }

    @Transactional
    public void deleteStudent(Integer isu) {
        changes.lock();
        if (!studentRepository.existsById(isu)) {
            throw new StudentNotFoundException(isu);
        }
        studentRepository.deleteById(isu);
        changes.record("student.deleted", isu, changes.actor(), null, "Студент удалён");
    }

    private void validate(Student student) {
        var violations = validator.validate(student);
        if (!violations.isEmpty()) {
            throw new jakarta.validation.ConstraintViolationException(violations);
        }
    }
}