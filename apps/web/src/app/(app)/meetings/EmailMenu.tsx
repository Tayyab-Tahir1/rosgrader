"use client";

import { Check, ChevronDown, Copy, Mail } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Mailto } from "@/lib/meetings/mailto";

export interface AbsenceMail {
  label: string;
  count: number;
  mail: Mailto;
}

/** Copies the addresses when the mailto: link would be too long for the mail app. */
function CopyAddresses({ mail, label }: { mail: Mailto; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        void navigator.clipboard?.writeText(mail.addresses.join("; ")).then(() => setCopied(true));
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {copied ? "Addresses copied" : label}
    </Button>
  );
}

/**
 * The list's email actions: everyone (BCC) and the students absent on a recent day (BCC). Both open the computer's
 * mail app (Outlook) with the subject filled in; nothing is sent from ROSGrader.
 */
export function EmailMenu({ all, missing, absences }: { all: Mailto | null; missing: number; absences: AbsenceMail[] }) {
  return (
    <>
      {all && all.addresses.length > 0 &&
        (all.fits ? (
          <Button asChild variant="outline" size="sm">
            <a href={all.href} data-testid="email-all" title={missing > 0 ? `${missing} student(s) have no email and are left out` : undefined}>
              <Mail aria-hidden /> Email all
            </a>
          </Button>
        ) : (
          <CopyAddresses mail={all} label="Copy all addresses" />
        ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" disabled={absences.length === 0} data-testid="email-absentees">
            <Mail aria-hidden /> Email absentees <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Students absent on</DropdownMenuLabel>
          {absences.map((a) => (
            <DropdownMenuItem key={a.label} asChild>
              {a.mail.fits ? (
                <a href={a.mail.href}>
                  {a.label} <span className="ml-auto pl-4 font-mono text-xs text-ink-3">{a.count} absent</span>
                </a>
              ) : (
                <button type="button" onClick={() => void navigator.clipboard?.writeText(a.mail.addresses.join("; "))}>
                  Copy addresses · {a.label}
                </button>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
