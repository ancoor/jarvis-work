/** The Slack app JARVIS needs, as a manifest: paste it when creating the app at api.slack.com/apps (From a manifest). Read-only except chat:write, which JARVIS only uses after you approve a post. */
export const SLACK_MANIFEST = `display_information:
  name: JARVIS
  description: Lets JARVIS read your Slack messages as you, to find work you need to do. It posts only after you approve.
oauth_config:
  scopes:
    user:
      - channels:history
      - channels:read
      - groups:history
      - groups:read
      - im:history
      - im:read
      - mpim:history
      - mpim:read
      - users:read
      - chat:write
  redirect_urls:
    - https://localhost:53682/slack
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
`;
