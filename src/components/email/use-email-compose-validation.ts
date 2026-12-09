"use client";

import { useCallback, useId, useRef, useState } from "react";
import type { InputRef } from "antd";

export type EmailComposeField = "to" | "subject" | "body";

export function useEmailComposeValidation() {
  const [formError, setFormErrorState] = useState("");
  const [invalidField, setInvalidField] = useState<EmailComposeField | null>(null);
  const toRef = useRef<InputRef>(null);
  const subjectRef = useRef<InputRef>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const formErrorId = useId();

  const setFormError = useCallback((message: string) => {
    setFormErrorState(message);
    setInvalidField(null);
  }, []);

  const showFieldError = useCallback((field: EmailComposeField, message: string) => {
    setFormErrorState(message);
    setInvalidField(field);
    const target = field === "to" ? toRef.current : field === "subject" ? subjectRef.current : bodyRef.current;
    target?.focus();
  }, []);

  const clearFieldError = useCallback((field: EmailComposeField) => {
    if (invalidField !== field) return;
    setInvalidField(null);
    setFormErrorState("");
  }, [invalidField]);

  return {
    bodyRef,
    clearFieldError,
    formError,
    formErrorId,
    invalidField,
    setFormError,
    showFieldError,
    subjectRef,
    toRef,
  };
}
