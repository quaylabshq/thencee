import React from "react";

export type IconGlyph = React.ComponentType<
  Omit<React.SVGProps<SVGSVGElement>, "ref"> & { size?: number | string }
>;
