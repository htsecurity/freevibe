export const projectPermissions=["ask","plan","auto-edit","claude-auto","dont-ask","workspace","review","full-access"] as const;
export type ProjectPermission=typeof projectPermissions[number];
