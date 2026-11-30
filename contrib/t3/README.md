# Start the T3 bridge at login

First run the foreground setup in the [project README](../../README.md#use-your-subscriptions-in-t3-code-optional) and check that your accounts appear in T3. Stop the foreground process before starting the service on the same port.

1. Run `command -v gjs` and `realpath contrib/t3/bridge.js` in your checkout. Keep the checkout in a stable location.
2. Open `systemctl --user edit --force --full t3-usage-bridge.service`. Use the example below, replacing the executable and script paths with the paths from step 1. If your provider CLIs are in a custom directory, include it in the service's PATH.

   ```ini
   [Unit]
   Description=LLM Usage quota source for T3 Code

   [Service]
   ExecStart="/path/to/gjs" -m "/path/to/llm-usage/contrib/t3/bridge.js"
   Environment="PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin"
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=default.target
   ```

3. Run `systemctl --user enable --now t3-usage-bridge.service` and check `curl --fail http://127.0.0.1:3765/health`. Use the HTTP source URL ending in `/quota` in T3. After updating the checkout, recompile the schema and restart the service.

The service follows the Antigravity session T3 already keeps: it polls `agy` while T3 reports the provider as authenticated, and it stays away from the CLI when T3 reports it as signed out. If T3 runs with a non-default data directory, add `Environment="T3CODE_HOME=/path/to/t3"` to the unit so that decision keeps working.

To remove the integration, remove the HTTP source in T3, run `systemctl --user disable --now t3-usage-bridge.service`, delete the unit file you created and run `systemctl --user daemon-reload`.
