-- S734: read-only Skool community search for the Chime In connector (Cloudflare Worker `chime-in`).
-- The Worker calls POST /rest/v1/rpc/chimein_find_communities with the publishable key plus a private
-- Chime In key; the function only answers when sha256(p_key) is in chimein_api_keys.
-- Returns community-level facts only (no owner or member names, ids or emails). No LLM, $0.

create table if not exists public.chimein_api_keys (
  key_hash   text primary key,
  label      text not null default '',
  created_at timestamptz not null default now()
);
alter table public.chimein_api_keys enable row level security;   -- no policies: not readable through the API
revoke all on public.chimein_api_keys from anon, authenticated;

create index if not exists skool_communities_chimein_fts
  on public.skool_communities
  using gin (to_tsvector('english', coalesce(display_name,'') || ' ' || coalesce(description,'')));

create or replace function public.chimein_find_communities(
  p_key text,
  p_query text,
  p_limit int default 15,
  p_min_members int default 50,
  p_max_members int default null,
  p_free_only boolean default false
) returns table (
  slug text, url text, name text, about text, members int, posts int,
  membership text, price text, last_active date, posts_per_week numeric, match_rank real
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if p_key is null or not exists (
    select 1 from public.chimein_api_keys k
    where k.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if coalesce(trim(p_query), '') = '' then
    return;
  end if;

  return query
  with q as (select websearch_to_tsquery('english', left(p_query, 200)) as tsq)
  select c.slug,
         'https://www.skool.com/' || c.slug,
         c.display_name,
         left(coalesce(nullif(c.description, ''), c.lp_description, ''), 280),
         c.total_members,
         c.total_posts,
         case c.membership_model when '1' then 'free' when '3' then 'free + paid tiers'
                                 when '2' then 'paid' when '4' then 'paid' when '5' then 'paid' else 'unknown' end,
         c.display_price,
         c.community_updated_at::date,
         round(c.peer_posts_per_week, 1),
         ts_rank(to_tsvector('english', coalesce(c.display_name,'') || ' ' || coalesce(c.description,'')), q.tsq)
  from public.skool_communities c, q
  where coalesce(c.is_demo, false) = false
    and to_tsvector('english', coalesce(c.display_name,'') || ' ' || coalesce(c.description,'')) @@ q.tsq
    and coalesce(c.total_members, 0) >= coalesce(p_min_members, 0)
    and (p_max_members is null or coalesce(c.total_members, 0) <= p_max_members)
    and (not coalesce(p_free_only, false) or c.membership_model in ('1', '3'))
    and c.community_updated_at > now() - interval '30 days'
  order by ts_rank(to_tsvector('english', coalesce(c.display_name,'') || ' ' || coalesce(c.description,'')), q.tsq)
           * ln(coalesce(c.total_members, 0) + 2) desc
  limit least(greatest(coalesce(p_limit, 15), 1), 25);
end;
$$;

revoke all on function public.chimein_find_communities(text, text, int, int, int, boolean) from public;
grant execute on function public.chimein_find_communities(text, text, int, int, int, boolean) to anon;
