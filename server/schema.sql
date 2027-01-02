-- ゼミログの同期の保存先。中身（data）は端末で暗号化済みで、ここからは読めない
create table if not exists owner (one boolean primary key default true check (one), auth text not null);
create table if not exists spaces (id text primary key, auth text not null, rev bigint not null default 0, created_at timestamptz not null default now());
create table if not exists items (space text not null references spaces(id) on delete cascade, id text not null, rev bigint not null, data text not null, primary key (space, id));
create index if not exists items_rev on items (space, rev);
create table if not exists blobs (space text not null references spaces(id) on delete cascade, id text not null, seq int not null, size bigint not null, primary key (space, id, seq));
create table if not exists pairs (id text primary key, data text not null, until timestamptz not null);
