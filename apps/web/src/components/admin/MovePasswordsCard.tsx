import { KeyRound, MailPlus } from "lucide-react";
import { Button } from "@/components/ui/button";

type FormAction = (formData: FormData) => Promise<void>;

interface Props {
  /** Active users without a password (S33). */
  withoutPassword: number;
  /** Pending invites sent with the old (Uni-ID) instructions / without any email. */
  pending: { old: number; unbound: number };
  sendSetupLinks: FormAction;
  resendInvites: FormAction;
}

/** Admin → Users while the move to passwords has work left: bulk set-up links and re-sent invites. Hidden when done. */
export function MovePasswordsCard({ withoutPassword, pending, sendSetupLinks, resendInvites }: Props) {
  if (withoutPassword === 0 && pending.old === 0 && pending.unbound === 0) return null;
  const people = (n: number) => (n === 1 ? "1 person has" : `${n} people have`);
  const invites = (n: number) => (n === 1 ? "1 pending invite was" : `${n} pending invites were`);
  return (
    <section aria-labelledby="move-passwords-title" data-testid="move-passwords" className="mx-5 mt-4 grid gap-3 rounded-[var(--panel-radius)] border border-accent/40 bg-accent-soft/50 p-4">
      <div>
        <h2 id="move-passwords-title" className="flex items-center gap-2 text-[0.9375rem] font-semibold">
          <KeyRound className="size-4 text-accent" aria-hidden /> Move to passwords
        </h2>
        <p className="text-xs text-ink-2">People now sign in with their email and a password. Each link goes to the account&apos;s own email.</p>
      </div>
      <ul className="grid gap-2 text-[0.8125rem]">
        {withoutPassword > 0 && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{people(withoutPassword)} no password yet.</span>
            <form action={sendSetupLinks}>
              <Button size="xs" variant="outline">
                <MailPlus aria-hidden /> Email set-up links
              </Button>
            </form>
          </li>
        )}
        {pending.old > 0 && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{invites(pending.old)} sent with the old instructions.</span>
            <form action={resendInvites}>
              <Button size="xs" variant="outline">
                <MailPlus aria-hidden /> Resend them
              </Button>
            </form>
          </li>
        )}
        {pending.unbound > 0 && (
          <li className="text-ink-2" data-testid="unbound-invites">
            {pending.unbound} pending {pending.unbound === 1 ? "invite has" : "invites have"} no email — revoke {pending.unbound === 1 ? "it" : "them"} and invite again.
          </li>
        )}
      </ul>
    </section>
  );
}
