// Dialogs: the pieces they need in every state, and the app's real dialogs rebuilt from package classes.
import "./dialogs.css";
import { ChevronRight, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Choice, type Mode, Path, Setting } from "./dialog-kit.js";
import { specs, type Spec } from "./dialog-specs.js";
import { addSection } from "./sections.js";
import { type Row, States } from "./patterns.js";

const pathRows: readonly Row[] = [
  ["Default", <Path key="path" value="/Projects/thencee/private-repo" />],
  ["Hover", "The text never changes; the title tooltip shows the full value."],
  [
    "Disabled",
    <span key="path" className="th-path" aria-disabled="true">
      <span className="th-path__tail">/Projects/thencee/private-repo</span>
    </span>,
  ],
  ["Error", <Path key="path" value="/Projects/thencee/missing" invalid />],
  [
    "Long content",
    <Path
      key="path"
      value="https://share.thencee.app/projects/thencee-desktop-and-service-release-coordination/sessions/7Qm2vX9kLp4RtN8sWc3yZ"
    />,
  ],
];

function ChoiceSpecimen({
  force,
  disabled,
  invalid,
  long,
}: {
  force?: string;
  disabled?: boolean;
  invalid?: boolean;
  long?: boolean;
}) {
  const name = `choice-${force}${disabled}${invalid}${long}`;
  return (
    <fieldset
      className="th-choice"
      aria-invalid={invalid || undefined}
      disabled={disabled}
    >
      <legend className="th-choice__legend">
        Visible to
        <span className="th-choice__legend-meta">Expires in 7 days</span>
      </legend>
      <div className="th-choice__options">
        <Choice
          name={name}
          title={
            long ? "Teammates in Thencee desktop and service release" : "Team"
          }
          hint={`Sign-in required${long ? ", with an account in this project on this service" : ""}`}
          checked={!invalid}
          force={force}
        />
        <Choice name={name} title="Anyone with the link" hint="No sign-in" />
      </div>
    </fieldset>
  );
}

const choiceRows: readonly Row[] = [
  ["Default", <ChoiceSpecimen key="choice" />],
  ["Hover", <ChoiceSpecimen key="choice" force="hover" />],
  ["Focus", <ChoiceSpecimen key="choice" force="focus" />],
  ["Selected", "The first option in every specimen: a fill and a filled dot."],
  ["Disabled", <ChoiceSpecimen key="choice" disabled />],
  ["Error", <ChoiceSpecimen key="choice" invalid />],
  ["Long content", <ChoiceSpecimen key="choice" long />],
];

function DisclosureSpecimen({
  force,
  open,
  disabled,
  long,
}: {
  force?: string;
  open?: boolean;
  disabled?: boolean;
  long?: boolean;
}) {
  return (
    <details
      className="th-disclosure"
      open={open}
      aria-disabled={disabled || undefined}
    >
      <summary className="th-disclosure__summary" data-force={force}>
        <SlidersHorizontal aria-hidden="true" />
        <span className="th-disclosure__label">
          {long ? "Options for previews and watch-only teammates" : "Options"}
        </span>
        <span className="th-disclosure__value">
          Previews off{long && " · Skills and file paths on · 3 watch only"}
        </span>
        <ChevronRight aria-hidden="true" />
      </summary>
      <div className="th-disclosure__body">
        <div className="th-choice__options">
          <Setting
            title="Include tool previews"
            hint="May show private code."
          />
        </div>
      </div>
    </details>
  );
}

const disclosureRows: readonly Row[] = [
  ["Default", <DisclosureSpecimen key="disclosure" />],
  ["Hover", <DisclosureSpecimen key="disclosure" force="hover" />],
  ["Focus", <DisclosureSpecimen key="disclosure" force="focus" />],
  ["Pressed", <DisclosureSpecimen key="disclosure" force="active" />],
  ["Open", <DisclosureSpecimen key="disclosure" open />],
  ["Disabled", <DisclosureSpecimen key="disclosure" disabled />],
  ["Long content", <DisclosureSpecimen key="disclosure" long />],
];

const titles = { error: "Error", loading: "Loading", long: "Long content" };

function Proof({ spec }: { spec: Spec }) {
  const [mode, setMode] = useState<Mode>("default");
  const modes: readonly (readonly [Mode, string])[] = [
    ["default", "Default"],
    ["error", "Error"],
    ["loading", "Loading"],
    ...(spec.extra ? [[spec.extra.mode, spec.extra.label] as const] : []),
  ];
  return (
    <div className="g-dialog" data-proof-dialog={spec.id}>
      <div className="g-dialog__head">
        <h3 className="g-dialog__name">{spec.name}</h3>
        <span className="th-badge">{spec.kind}</span>
        <div
          className="th-segmented g-dialog__modes"
          role="radiogroup"
          aria-label={`${spec.name} state`}
        >
          {modes.map(([item, label]) => (
            <button
              key={item}
              type="button"
              role="radio"
              className="th-segmented__item"
              aria-checked={item === mode}
              data-proof-mode={item}
              onClick={() => setMode(item)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="g-dialog__frames">
        {(["light", "dark"] as const).map((theme) => (
          <figure key={theme} className="g-dialog__figure">
            <figcaption className="g-specimen__title">
              {theme === "light" ? "Light" : "Dark"}
            </figcaption>
            <div
              className="g-dialog-stage"
              data-theme={theme}
              data-proof-frame={`${spec.id}-${theme}`}
            >
              {spec.render(mode)}
            </div>
          </figure>
        ))}
        {(["error", "loading", "long"] as const).map((item) => (
          <figure key={item} className="g-dialog__figure">
            <figcaption className="g-specimen__title">
              {titles[item]}
            </figcaption>
            {item === "long" && spec.longNote ? (
              <p className="g-states__note">{spec.longNote}</p>
            ) : (
              <div
                className="g-dialog-stage"
                data-proof-static={`${spec.id}-${item}`}
              >
                {spec.render(item)}
              </div>
            )}
          </figure>
        ))}
      </div>
    </div>
  );
}

function Dialogs() {
  return (
    <section id="dialogs" className="g-section">
      <h2 className="g-section__title">Dialogs</h2>
      <p className="g-muted">
        The rules are in the package README. Below are the pieces in every
        state, then the app’s dialogs built from package classes only.
      </p>
      <div className="g-measure-sm">
        <h3 className="g-subtitle">Path</h3>
        <States rows={pathRows} />
        <h3 className="g-subtitle">Choice list</h3>
        <States rows={choiceRows} />
        <h3 className="g-subtitle">Disclosure</h3>
        <States rows={disclosureRows} />
      </div>
      <h3 className="g-subtitle">The app’s dialogs</h3>
      <div className="th-stack th-stack--gap-8">
        {specs.map((spec) => (
          <Proof key={spec.id} spec={spec} />
        ))}
      </div>
    </section>
  );
}

addSection({ id: "dialogs", label: "Dialogs", Section: Dialogs });
