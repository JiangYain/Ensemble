export const UPDATE_TARGETS = ["checkout", "codex", "cursor", "global"] as const;
export type UpdateTarget = typeof UPDATE_TARGETS[number];
export type VersionRelation = "current" | "available" | "ahead" | "unknown";

export interface InstalledCopy {
  target: UpdateTarget;
  version: string;
}

export type UpdateFailure =
  | "registry" | "release_changed" | "missing" | "npm" | "permissions" | "install" | "codex"
  | "source_dirty" | "source_branch" | "source_revision" | "source_diverged" | "rollback";

export interface UpdateJob {
  target: UpdateTarget;
  version: string;
  phase: "installing" | "installed" | "failed";
  failure?: UpdateFailure;
  recoveryPath?: string;
}

export interface VersionStatus {
  running: string;
  activeTarget: UpdateTarget | null;
  relation: VersionRelation;
  latest: string | null;
  checkedAt: string;
  checkFailed: boolean;
  copies: (InstalledCopy & { relation: VersionRelation })[];
  job: UpdateJob | null;
}
