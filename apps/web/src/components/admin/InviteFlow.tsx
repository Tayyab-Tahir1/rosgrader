"use client";

import { Check, Copy, Link2, Mail, ShieldCheck, UserPlus, UserRound } from "lucide-react";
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
  /** Set when the invitation was queued for email to this address. */
  emailedTo?: string;
  error?: string;
}

type InviteAction = (prev: InviteFormState, formData: FormData) => Promise<InviteFormState>;

const ROLE_CHOICES = [
  { value: "grader", label: "Grader", icon: UserRound, body: "Grades the students assigned to them and sees their own history." },
  { value: "admin", label: "Admin", icon: ShieldCheck, body: "Everything: all students and grades, allocation, users, exports, publishing." },
] as const;

/** Admin invite flow: choose the role first, optionally bind an email, pick expiry, then copy the one-time link. */
/** A workbook grader without an account the invite can be "for" (their history moves to the new user). */
export interface PendingGraderChoice {
  id: number;
  excelName: string;
}

interface InviteFlowProps {
  action: InviteAction;
  defaultOpen?: boolean;
  initialState?: InviteFormState;
  pendingGraders?: PendingGraderChoice[];
}

export function InviteFlow({ action, defaultOpen = false, initialState = {}, pendingGraders = [] }: InviteFlowProps) {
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
        <InviteForm key={formKey} action={action} initialState={initialState} pendingGraders={pendingGraders} />
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({ action, initialState, pendingGraders }: { action: InviteAction; initialState: InviteFormState; pendingGraders: PendingGraderChoice[] }) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const [role, setRole] = useState<"grader" | "admin">(initialState.role ?? "grader");
  const [mode, setMode] = useState<"email" | "link">("email");
  if (state.link) return <InviteLink link={state.link} role={state.role ?? role} emailedTo={state.emailedTo} />;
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
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-[0.8125rem] font-medium">2. How they get the link</legend>
        <label className="flex items-center gap-2 text-[0.8125rem]">
          <input type="radio" name="mode" value="email" checked={mode === "email"} onChange={() => setMode("email")} className="accent-[var(--accent)]" />
          <Mail className="size-4 text-ink-2" aria-hidden /> Email the invitation
        </label>
        <label className="flex items-center gap-2 text-[0.8125rem]">
          <input type="radio" name="mode" value="link" checked={mode === "link"} onChange={() => setMode("link")} className="accent-[var(--accent)]" />
          <Link2 className="size-4 text-ink-2" aria-hidden /> I&apos;ll send the link myself
        </label>
      </fieldset>
      <div className="grid gap-1.5">
        <Label htmlFor="boundEmail">{mode === "email" ? "3. Their TalTech email" : "3. Their TalTech email (optional)"}</Label>
        <Input
          id="boundEmail"
          name="boundEmail"
          type="email"
          required={mode === "email"}
          placeholder={mode === "email" ? "The link is emailed here" : "Only this account can use the link"}
          aria-describedby="boundEmail-help"
        />
        <p id="boundEmail-help" className="text-xs text-ink-3">
          {mode === "email" ? "The invitation is tied to this address: only this account can use the link." : "Leave empty to let whoever opens the link join."}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="expiresInDays">4. Link expires after</Label>
        <NativeSelect id="expiresInDays" name="expiresInDays" defaultValue="7" className="w-40">
          <option value="1">1 day</option>
          <option value="3">3 days</option>
          <option value="7">7 days</option>
          <option value="14">14 days</option>
        </NativeSelect>
      </div>
      {pendingGraders.length > 0 && (
        <div className="grid gap-1.5">
          <Label htmlFor="pendingGraderId">5. This person is… (Excel grader name, optional)</Label>
          <NativeSelect id="pendingGraderId" name="pendingGraderId" defaultValue="" className="w-64" aria-describedby="pendingGraderId-help">
            <option value="">Nobody from the workbook</option>
            {pendingGraders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.excelName}
              </option>
            ))}
          </NativeSelect>
          <p id="pendingGraderId-help" className="text-xs text-ink-3">
            Their rows from the imported workbook move to them when they first sign in; rows someone else holds now stay as history.
          </p>
        </div>
      )}
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" disabled={pending}>
          {mode === "email" ? <Mail aria-hidden /> : <Link2 aria-hidden />} {mode === "email" ? `Send ${role} invitation` : `Create ${role} invite link`}
        </Button>
      </DialogFooter>
    </form>
  );
}

function InviteLink({ link, role, emailedTo }: { link: string; role: "admin" | "grader"; emailedTo?: string }) {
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
        <DialogTitle>{emailedTo ? `${role === "admin" ? "Admin" : "Grader"} invitation on its way` : `${role === "admin" ? "Admin" : "Grader"} invite link ready`}</DialogTitle>
        <DialogDescription>
          {emailedTo ? (
            <span data-testid="invite-emailed">
              Emailed to <strong>{emailedTo}</strong>. If it doesn&apos;t arrive, copy the link below and send it yourself — it is shown only once.
            </span>
          ) : (
            "Copy it now and send it yourself. For security it is shown only once."
          )}
        </DialogDescription>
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
