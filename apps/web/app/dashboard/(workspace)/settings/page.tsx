"use client";

import * as React from "react";
import { useForm, type SubmitHandler } from "react-hook-form";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { User, Shield, Sliders, LogOut, Check } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import {
  PageHeader,
  PageShell,
  Panel,
  PanelHeader,
} from "~/components/primitives/layout";
import { useUser, useUpdateProfile, useSignOut } from "~/hooks/api/auth";
import { mapActionError } from "~/lib/errors";

type ProfileFormValues = {
  fullName: string;
};

export default function SettingsPage() {
  const router = useRouter();
  const { user, isLoading: userLoading } = useUser();
  const { updateProfileAsync, isPending: updatePending } = useUpdateProfile();
  const { signOutAsync, status: signOutStatus } = useSignOut();

  const [savedSuccess, setSavedSuccess] = React.useState(false);
  const [signingOut, setSigningOut] = React.useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOutAsync();
    } catch {
      toast.error("Signed out locally, but the server didn't confirm.");
    } finally {
      router.replace("/login");
    }
  };

  const {
    register,
    handleSubmit,
    setValue,
    formState: { isDirty },
  } = useForm<ProfileFormValues>({
    defaultValues: {
      fullName: "",
    },
  });

  React.useEffect(() => {
    if (user?.fullName) {
      setValue("fullName", user.fullName);
    }
  }, [user, setValue]);

  const onSubmit: SubmitHandler<ProfileFormValues> = async (values) => {
    try {
      const updated = await updateProfileAsync({
        fullName: values.fullName.trim(),
      });
      if (updated) {
        setSavedSuccess(true);
        toast.success("Profile updated successfully");
        setTimeout(() => setSavedSuccess(false), 2000);
      }
    } catch (err) {
      toast.error(mapActionError(err, "Failed to update profile"));
    }
  };

  return (
    <PageShell>
      <PageHeader
        eyebrow="Account"
        title="Settings"
        description="Manage your profile, account security, and workspace defaults."
      />

      <div className="max-w-3xl space-y-6">
        {/* ── Profile Section ────────────────────────────────────── */}
        <Panel className="overflow-hidden p-5 md:p-6">
          <PanelHeader
            title="Profile"
            description="Personal details and display name."
          />

          {userLoading ? (
            <div className="mt-4 space-y-4">
              <Skeleton className="h-10 w-full max-w-md" />
              <Skeleton className="h-10 w-32" />
            </div>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)} className="mt-4 space-y-5">
              <div className="space-y-2">
                <label
                  htmlFor="fullName"
                  className="mono-label block text-ink-3"
                >
                  Full Name
                </label>
                <Input
                  id="fullName"
                  type="text"
                  placeholder="Your full name"
                  className="max-w-md"
                  {...register("fullName", { required: true, maxLength: 80 })}
                />
                <p className="text-[12px] text-ink-4">
                  This is displayed on your workspace avatar and activity logs.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <Button
                  type="submit"
                  disabled={updatePending || !isDirty}
                  aria-busy={updatePending}
                >
                  {savedSuccess ? (
                    <>
                      <Check className="size-4 text-brand" />
                      Saved
                    </>
                  ) : updatePending ? (
                    "Saving…"
                  ) : (
                    "Save Changes"
                  )}
                </Button>
              </div>
            </form>
          )}
        </Panel>

        {/* ── Account Credentials ─────────────────────────────────── */}
        <Panel className="overflow-hidden p-5 md:p-6">
          <PanelHeader
            title="Account & Security"
            description="Your login credentials and account identifier."
          />

          <div className="mt-4 space-y-4">
            <div className="space-y-1">
              <span className="mono-label block text-ink-4">Email Address</span>
              <div className="flex items-center gap-2">
                <Input
                  type="email"
                  value={user?.email ?? ""}
                  disabled
                  readOnly
                  className="max-w-md bg-inset/50 text-ink-3 cursor-not-allowed"
                />
                <span className="mono-label text-[10px] text-brand bg-brand-wash px-2 py-1 rounded">
                  Verified
                </span>
              </div>
            </div>

            <div className="space-y-1 pt-2">
              <span className="mono-label block text-ink-4">Account ID</span>
              <p className="font-mono text-[12px] text-ink-4 select-all">
                {user?.id ?? "—"}
              </p>
            </div>
          </div>
        </Panel>

        {/* ── Preferences ────────────────────────────────────────── */}
        <Panel className="overflow-hidden p-5 md:p-6">
          <PanelHeader
            title="Appearance & Preferences"
            description="Visual theme and system interface defaults."
          />

          <div className="mt-4 flex items-center justify-between py-2 border-t border-hairline pt-4">
            <div>
              <p className="text-[14px] font-medium text-ink">Interface Theme</p>
              <p className="text-[12px] text-ink-4">
                Obsidian Dark theme optimized for dynamic canvas creation.
              </p>
            </div>
            <span className="mono-label text-ink-3 bg-raised border border-hairline px-2.5 py-1 rounded-md">
              Obsidian Dark
            </span>
          </div>
        </Panel>

        {/* ── Danger Zone ────────────────────────────────────────── */}
        <Panel className="overflow-hidden p-5 border-danger/20 bg-danger/5 md:p-6">
          <PanelHeader
            title="Sign Out"
            description="End your active session on this device."
          />

          <div className="mt-4 pt-2">
            <Button
              variant="destructive"
              onClick={handleSignOut}
              disabled={signingOut || signOutStatus === "pending"}
              className="gap-2"
            >
              <LogOut className="size-4" />
              {signingOut || signOutStatus === "pending" ? "Signing out…" : "Sign Out of Account"}
            </Button>
          </div>
        </Panel>
      </div>
    </PageShell>
  );
}
