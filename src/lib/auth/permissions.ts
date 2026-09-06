// Role-based access control. Roles are ordered by privilege; each action requires a
// minimum role. Enforced server-side in every mutating action AND used to gate UI.
//
//   viewer   — read-only (dashboard, posts, analytics, inbox view)
//   editor   — + compose / schedule / publish / reply
//   approver — + approve / reject posts
//   admin    — + manage connected accounts and team members

export const ROLES = ["viewer", "editor", "approver", "admin"] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { viewer: 0, editor: 1, approver: 2, admin: 3 };

export type Action =
  | "view"
  | "compose"
  | "reply"
  | "approve"
  | "manage_accounts"
  | "manage_users";

const REQUIRED: Record<Action, Role> = {
  view: "viewer",
  compose: "editor",
  reply: "editor",
  approve: "approver",
  manage_accounts: "admin",
  manage_users: "admin",
};

function asRole(role: string): Role {
  return (ROLES as readonly string[]).includes(role) ? (role as Role) : "viewer";
}

export function can(role: string, action: Action): boolean {
  return RANK[asRole(role)] >= RANK[REQUIRED[action]];
}

export function roleAtLeast(role: string, min: Role): boolean {
  return RANK[asRole(role)] >= RANK[min];
}

// Throwing guard for use inside server actions.
export function assertCan(role: string, action: Action): void {
  if (!can(role, action)) {
    throw new Error(`Your role (${role}) is not permitted to ${action.replace("_", " ")}.`);
  }
}
