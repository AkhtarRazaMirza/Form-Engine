"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { ArrowRight, Check, Loader2 } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { AuthField } from "~/components/auth/auth-shell";
import { useSignup } from "~/hooks/api/auth";
import { mapSignUpError } from "~/lib/errors";
import { cn } from "~/lib/utils";

interface SignupValues {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

const RULES = [
  { label: "8+ characters", test: (value: string) => value.length >= 8 },
  { label: "A number", test: (value: string) => /\d/.test(value) },
  { label: "A letter", test: (value: string) => /[a-zA-Z]/.test(value) },
];

export function SignupForm() {
  const router = useRouter();
  const { createUserWithEmailAndPasswordAsync } = useSignup();
  const [formError, setFormError] = React.useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({ mode: "onBlur" });

  const password = watch("password") ?? "";

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await createUserWithEmailAndPasswordAsync({
        fullName: values.fullName,
        email: values.email,
        password: values.password,
      });
      router.replace("/dashboard");
    } catch (error) {
      setFormError(mapSignUpError(error).message);
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      {formError && (
        <p
          role="alert"
          className="rounded-md border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[13px] leading-relaxed text-danger"
        >
          {formError}
        </p>
      )}

      <AuthField id="fullName" label="Full name" error={errors.fullName?.message}>
        <Input
          id="fullName"
          autoComplete="name"
          autoFocus
          placeholder="Ada Lovelace"
          aria-invalid={!!errors.fullName}
          aria-describedby={errors.fullName ? "fullName-error" : undefined}
          className="h-11"
          {...register("fullName", {
            required: "Enter your name.",
            // The users.full_name column is varchar(80); a longer value would
            // fail as a 500 rather than a validation message.
            maxLength: { value: 80, message: "Keep this under 80 characters." },
          })}
        />
      </AuthField>

      <AuthField id="email" label="Email" error={errors.email?.message}>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="you@company.com"
          aria-invalid={!!errors.email}
          aria-describedby={errors.email ? "email-error" : undefined}
          className="h-11"
          {...register("email", {
            required: "Enter your email address.",
            pattern: {
              value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
              message: "That doesn't look like an email address.",
            },
          })}
        />
      </AuthField>

      <AuthField id="password" label="Password" error={errors.password?.message}>
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          placeholder="••••••••"
          aria-invalid={!!errors.password}
          aria-describedby={errors.password ? "password-error" : "password-rules"}
          className="h-11"
          {...register("password", {
            required: "Choose a password.",
            minLength: { value: 8, message: "Use at least 8 characters." },
          })}
        />
      </AuthField>

      <ul id="password-rules" className="flex flex-wrap gap-x-4 gap-y-1.5">
        {RULES.map((rule) => {
          const met = rule.test(password);
          return (
            <li
              key={rule.label}
              className={cn(
                "flex items-center gap-1.5 text-[12px] transition-colors duration-[120ms]",
                met ? "text-brand" : "text-ink-4",
              )}
            >
              <Check
                className={cn("size-3 transition-opacity", met ? "opacity-100" : "opacity-30")}
                aria-hidden
              />
              {rule.label}
              <span className="sr-only">{met ? " met" : " not met"}</span>
            </li>
          );
        })}
      </ul>

      <AuthField id="confirmPassword" label="Confirm password" error={errors.confirmPassword?.message}>
        <Input
          id="confirmPassword"
          type="password"
          autoComplete="new-password"
          placeholder="••••••••"
          aria-invalid={!!errors.confirmPassword}
          aria-describedby={errors.confirmPassword ? "confirmPassword-error" : undefined}
          className="h-11"
          {...register("confirmPassword", {
            required: "Repeat your password.",
            validate: (value) => value === password || "Passwords don't match.",
          })}
        />
      </AuthField>

      <Button
        type="submit"
        size="lg"
        disabled={isSubmitting}
        aria-busy={isSubmitting}
        className="h-11 w-full"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Creating account…
          </>
        ) : (
          <>
            Create account
            <ArrowRight className="size-4" />
          </>
        )}
      </Button>
    </form>
  );
}
