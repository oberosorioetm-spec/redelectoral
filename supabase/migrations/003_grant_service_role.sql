GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.campaigns,
  public.municipalities,
  public.localities,
  public.users,
  public.sessions,
  public.leader_localities,
  public.api_config,
  public.api_usage_logs
TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
