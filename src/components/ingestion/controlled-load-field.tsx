"use client";

import * as React from "react";
import {
  Controller,
  type Control,
  type FieldPath,
} from "react-hook-form";

import { Input, type InputProps } from "@/components/kit/input";
import { Textarea, type TextareaProps } from "@/components/kit/textarea";
import type { LoadFormInput } from "@/lib/validation";

type ControlledFieldProps = {
  control: Control<LoadFormInput>;
  name: FieldPath<LoadFormInput>;
  normalize?: (value: string) => string;
  onValueChange?: (value: string) => void;
  onValueBlur?: (value: string) => void;
};

type ControlledLoadInputProps = ControlledFieldProps &
  Omit<
    InputProps,
    "defaultValue" | "name" | "onBlur" | "onChange" | "value"
  >;

type ControlledLoadTextareaProps = ControlledFieldProps &
  Omit<
    TextareaProps,
    "defaultValue" | "name" | "onBlur" | "onChange" | "value"
  >;

function displayValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}

/**
 * Ant inputs keep their own merged value state, so RHF's native `register()`
 * callback is not a safe integration: RHF can write the parsed default into
 * the DOM and a later Ant render can replace it with Ant's empty state. Keep
 * the value controlled through React for every field in the parsed-load form.
 */
export function ControlledLoadInput({
  control,
  name,
  normalize,
  onValueChange,
  onValueBlur,
  ...props
}: ControlledLoadInputProps) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Input
          {...props}
          ref={field.ref}
          name={field.name}
          value={displayValue(field.value)}
          onChange={(event) => {
            const nextValue = normalize
              ? normalize(event.currentTarget.value)
              : event.currentTarget.value;
            field.onChange(nextValue);
            onValueChange?.(nextValue);
          }}
          onBlur={(event) => {
            field.onBlur();
            onValueBlur?.(event.currentTarget.value);
          }}
        />
      )}
    />
  );
}

export function ControlledLoadTextarea({
  control,
  name,
  normalize,
  onValueChange,
  onValueBlur,
  ...props
}: ControlledLoadTextareaProps) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Textarea
          {...props}
          ref={field.ref}
          name={field.name}
          value={displayValue(field.value)}
          onChange={(event) => {
            const nextValue = normalize
              ? normalize(event.currentTarget.value)
              : event.currentTarget.value;
            field.onChange(nextValue);
            onValueChange?.(nextValue);
          }}
          onBlur={(event) => {
            field.onBlur();
            onValueBlur?.(event.currentTarget.value);
          }}
        />
      )}
    />
  );
}
