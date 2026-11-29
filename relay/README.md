# Relay

The room relay forwards connection and gesture messages between paired devices. It is deployed together with the phone controller using the root `wrangler.toml`; see the main README for the Git deployment setup.

Room codes are shared secrets: anyone who knows a code can control that browser. The relay does not authenticate users or store messages. Use it only for a private prototype.
