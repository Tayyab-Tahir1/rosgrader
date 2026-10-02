import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Microsoft's four-square mark, drawn inline (no external asset; CSP stays unchanged). */
function MicrosoftMark() {
  return (
    <svg viewBox="0 0 21 21" aria-hidden className="size-4 shrink-0">
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

/**
 * Sign in with Microsoft: a plain top-level form POST to /login/microsoft (works without JavaScript), which sends the
 * browser to Microsoft's own page. `primary` when it is the only way in; otherwise a quiet secondary link.
 */
export function MicrosoftButton({ invite, next, primary = false }: { invite?: string; next?: string; primary?: boolean }) {
  return (
    <form method="post" action="/login/microsoft" aria-label="Sign in with Microsoft" className={primary ? "grid" : "inline"}>
      {invite && <input type="hidden" name="invite" value={invite} />}
      {next && <input type="hidden" name="next" value={next} />}
      {primary ? (
        <Button type="submit" variant="outline" className="w-full gap-2.5">
          <MicrosoftMark /> Sign in with Microsoft
        </Button>
      ) : (
        <Button type="submit" variant="link" size="sm" className="h-auto gap-1.5 px-0 font-medium">
          <MicrosoftMark /> Sign in with Microsoft instead <ArrowUpRight className="size-3.5" aria-hidden />
        </Button>
      )}
    </form>
  );
}
