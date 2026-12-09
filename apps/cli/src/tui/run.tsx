import { render } from "ink";
import { Fleet, agentKeysFromEnv } from "@convoy/core";
import { cloudConfig } from "../demo";
import { loadLaunchPrefs, loadProjectPrefs } from "../prefs";
import { App, SetupNeeded } from "./app";

export async function runTui(sshKeyPath: string): Promise<void> {
  let fleet: Fleet;
  try {
    fleet = new Fleet(cloudConfig());
  } catch (err) {
    const app = render(<SetupNeeded error={(err as Error).message} />);
    await app.waitUntilExit();
    return;
  }

  const app = render(
    <App
      fleet={fleet}
      launchPrefs={loadLaunchPrefs(fleet)}
      sshKeyPath={sshKeyPath}
      keys={agentKeysFromEnv()}
      projects={loadProjectPrefs()}
    />,
    { alternateScreen: true },
  );
  await app.waitUntilExit();
}
