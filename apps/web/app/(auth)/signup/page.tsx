import { SignupForm } from "~/components/signup-form";

export default function SignupPage() {
  return (
    <div className="relative flex min-h-svh w-full items-center justify-center p-6 md:p-10 bg-background overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-primary/10 via-background to-background pointer-events-none" />
      <div className="relative w-full max-w-md space-y-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-11 items-center justify-center rounded-xl bg-primary text-primary-foreground font-bold text-lg shadow-lg shadow-primary/25">
            F
          </div>
          <span className="text-xl font-bold tracking-tight">FormBuilder</span>
        </div>
        <div className="rounded-xl border bg-card/80 p-6 shadow-sm backdrop-blur-sm">
          <SignupForm />
        </div>
      </div>
    </div>
  );
}
