package com.example.demo.dto;

import com.example.demo.model.Student;

import java.time.LocalDate;
import java.util.Objects;

public record StudentPatch(String fio, String group, Integer dormNumber, Integer roomNumber,
                           LocalDate dateInDorm, Boolean isForeign, String notes) {

    public Student merge(Student current) {
        Student merged = new Student();
        merged.setIsu(current.getIsu());
        merged.setFio(Objects.requireNonNullElse(fio, current.getFio()));
        merged.setGroup(Objects.requireNonNullElse(group, current.getGroup()));
        merged.setDormNumber(Objects.requireNonNullElse(dormNumber, current.getDormNumber()));
        merged.setRoomNumber(Objects.requireNonNullElse(roomNumber, current.getRoomNumber()));
        merged.setDateInDorm(Objects.requireNonNullElse(dateInDorm, current.getDateInDorm()));
        merged.setIsForeign(Objects.requireNonNullElse(isForeign, current.getIsForeign()));
        merged.setNotes(Objects.requireNonNullElse(notes, current.getNotes()));
        return merged;
    }
}
