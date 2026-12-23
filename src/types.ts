// Tipos compartidos backend ↔ frontend (ver CONTRACT.md)

export type User = {
  id: number;
  email: string;
  name: string;
  role: 'admin' | 'user';
  locale: string | null;
  disabled: boolean; // desactivado: no entra, sus tokens no valen; sus sitios siguen en línea
  avatar: string | null; // "<id>:<color>" (src/views/avatars.ts); null = uno determinista por id
  created_at: string;
};

export type Site = {
  id: number;
  slug: string;
  owner_id: number;
  owner_email?: string;
  owner_role?: 'admin' | 'user' | null;
  title: string;
  visibility: 'public' | 'password';
  sandbox: boolean;
  size: number;
  files: number;
  updated_at: string;
  expires_at: string | null; // ISO UTC; null = nunca
  views: number; // navegaciones HTML contadas
  last_view_at: string | null;
  versions: number; // versiones anteriores guardadas
  redirects: string[]; // slugs anteriores que redirigen (301) a este sitio
  workspace: { id: number; slug: string; name: string } | null; // null = sitio personal
  name: string; // slug sin el prefijo del workspace ("demo" en "equipo/demo")
  note: string | null; // nota interna (panel/API/MCP; nunca en /s/*)
  note_by: { name: string; email: string } | null; // quién la editó por última vez
  note_at: string | null;
  tags: SiteTag[]; // etiquetas, con el color que tienen en el espacio del sitio
};

export type TagColor = 'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'purple';
export type SiteTag = { name: string; color: TagColor };

export type SiteVersion = { n: number; size: number; files: number; created_at: string };

/** 'full': actúa como el usuario. 'publish': solo publica y lista sus propios sitios (sin borrar ni ajustes). */
export type TokenScope = 'full' | 'publish';
export type ApiToken = {
  id: number;
  name: string;
  prefix: string;
  scope: TokenScope;
  expires_at: string | null; // ISO UTC; null = sin caducidad
  last_used: string | null;
  created_at: string;
};

// Filas internas (no se exponen al frontend)
export type UserRow = User & { pass_hash: string };
export type SiteRow = Omit<Site, 'sandbox' | 'versions' | 'redirects' | 'workspace' | 'name' | 'note_by' | 'tags'> & {
  note_by: number | null;
  note_by_name?: string | null;
  note_by_email?: string | null;
  tags_json?: string | null;
  sandbox: number;
  workspace_id: number | null;
  workspace_slug?: string | null;
  workspace_name?: string | null;
  pass_hash: string | null;
  created_at: string;
  versions?: number;
  redirects_list?: string | null;
};

// Papelera: sitio borrado (o expirado) que aún se puede restaurar. `slug` es el slug original.
export type TrashReason = 'user' | 'expired' | 'admin';
export type TrashedSite = {
  id: number;
  slug: string;
  title: string;
  owner_id: number;
  owner_email?: string;
  workspace: string | null; // slug del workspace (null = personal)
  size: number;
  files: number;
  versions: number;
  expires_at: string | null;
  deleted_at: string;
  deleted_reason: TrashReason;
  purge_at: string; // cuándo se borra definitivamente
};

// Uso de almacenamiento de un usuario (solo sitios vivos y sus versiones; la papelera no cuenta). null = ilimitado.
export type Usage = { bytes: number; sites: number; quota_bytes: number | null; max_sites: number | null };
// Límites guardados en la fila del usuario (null = el de la instancia; 0 = ilimitado).
export type UserLimits = { quota_mb: number | null; max_sites: number | null };

export type WorkspaceRole = 'owner' | 'editor' | 'viewer';
export type Workspace = {
  id: number;
  slug: string;
  name: string;
  icon: string | null; // "<figura>:<color>"; null = el automático
  role: WorkspaceRole | null; // mi rol (null: admin sin ser miembro)
  members: number;
  sites: number;
  usage?: Usage;
  limits?: UserLimits;
  created_at: string;
};
