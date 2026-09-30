"use client";

import { Check, Copy, Link2, ShieldCheck, UserPlus, UserRound } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

export interface InviteFormState {
  link?: string;
  role?: "admin" | "grader";
  error?: string;
}

type InviteAction = (prev: InviteFormState, formData: FormData) => Promise<InviteFormState>;

const ROLE_CHOICES = [
  { value: "grader", label: "Grader", icon: UserRound, body: "Grades the students assigned to them and sees their own history." },
  { value: "admin", label: "Admin", icon: ShieldCheck, body: "Everything: all students and grades, allocation, users, exports, publishing." },
] as const;

/** Admin invite flow: choose the role first, optionally bind an email, pick expiry, then copy the one-time link. */
export function InviteFlow({ action, defaultOpen = false, initialState = {} }: { action: InviteAction; defaultOpen?: boolean; initialState?: InviteFormState }) {
  const [open, setOpen] = useState(defaultOpen);
  const [formKey, setFormKey] = useState(0);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setFormKey((k) => k + 1);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <UserPlus aria-hidden /> Invite
        </Button>
      </DialogTrigger>
      <DialogContent>
        <InviteForm key={formKey} action={action} initialState={initialState} />
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({ action, initialState }: { action: InviteAction; initialState: InviteFormState }) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const [role, setRole] = useState<"grader" | "admin">(initialState.role ?? "grader");
  if (state.link) return <InviteLink link={state.link} role={state.role ?? role} />;
  return (
    <form action={formAction} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Invite someone</DialogTitle>
        <DialogDescription>They sign in with TalTech Uni-ID through a one-time link.</DialogDescription>
      </DialogHeader>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-[0.8125rem] font-medium">1. Role</legend>
        {ROLE_CHOICES.map((c) => (
          <label
            key={c.value}
            className={cn(
              "flex items-start gap-3 rounded-[var(--panel-radius)] border p-3 transition-colors",
              role === c.value ? "border-accent bg-accent-soft/60" : "border-rule hover:border-rule-strong",
            )}
          >
            <input type="radio" name="role" value={c.value} checked={role === c.value} onChange={() => setRole(c.value)} className="mt-1 accent-[var(--accent)]" />
            <c.icon className="mt-0.5 size-4 shrink-0 text-ink-2" aria-hidden />
            <span>
              <span className="block text-sm font-medium">{c.label}</span>
              <span className="block text-xs text-ink-2">{c.body}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-1.5">
        <Label htmlFor="boundEmail">2. Their TalTech email (optional)</Label>
        <Input id="boundEmail" name="boundEmail" type="email" placeholder="Only this account can use the link" aria-describedby="boundEmail-help" />
        <p id="boundEmail-help" className="text-xs text-ink-3">Leave empty to let whoever opens the link join.</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="expiresInDays">3. Link expires after</Label>
        <NativeSelect id="expiresInDays" name="expiresInDays" defaultValue="7" className="w-40">
          <option value="1">1 day</option>
          <option value="3">3 days</option>
          <option value="7">7 days</option>
          <option value="14">14 days</option>
        </NativeSelect>
      </div>
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" disabled={pending}>
          <Link2 aria-hidden /> Create {role} invite link
        </Button>
      </DialogFooter>
    </form>
  );
}

function InviteLink({ link, role }: { link: string; role: "admin" | "grader" }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{role === "admin" ? "Admin" : "Grader"} invite link ready</DialogTitle>
        <DialogDescription>Copy it now and send it yourself. For security it is shown only once.</DialogDescription>
      </DialogHeader>
      <div className="flex gap-2">
        <Input readOnly value={link} aria-label="One-time invite link" data-testid="invite-link" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="outline" onClick={copy} aria-live="polite">
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="text-xs text-ink-3">Works once. You can revoke it from the invites list until it is used.</p>
    </div>
  );
}
