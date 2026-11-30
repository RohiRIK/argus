import type { UserRow } from "./types";

export function UserAvatar({ user }: { user: UserRow }) {
  return (
    <span
      aria-hidden
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-primary/20 bg-primary/10 text-sm font-semibold uppercase text-primary"
    >
      {(user.displayName ?? user.username).charAt(0)}
    </span>
  );
}
