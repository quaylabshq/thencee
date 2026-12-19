import { setThemeChoice, useThemeChoice } from "../platform/theme.js";
import { SegmentedControl } from "../ui/segmented-control.js";
import { SettingsHeading } from "./settings-shared.js";

export function SettingsAppearance() {
  const choice = useThemeChoice();
  return (
    <>
      <SettingsHeading title="Appearance" />
      <div className="settings-group">
        <div className="settings-row">
          <div>
            <h3>Theme</h3>
            <p>System matches your Mac.</p>
          </div>
          <SegmentedControl
            label="Theme"
            value={choice}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
            onChange={setThemeChoice}
          />
        </div>
      </div>
    </>
  );
}
