import { Badge, useAnalyticsQuery } from "@databricks/appkit-ui/react";
import type { DesignBindingProps } from "@databricks/appkit-ui/react/beta";
import type { ComponentProps } from "react";

import type Deliveries from "../pages/deliveries";
import type { Delivery } from "../pages/deliveries";

type Props = DesignBindingProps<ComponentProps<typeof Deliveries>>;
export const source = {
  kind: "fixture",
  revision: "sample",
} satisfies Props["source"];

export default function Binding({ source, children }: Props) {
  const designScope = source.kind === "fixture" ? source : undefined;
  const query = useAnalyticsQuery<Delivery[], "deliveries">(
    "deliveries",
    undefined,
    { designScope },
  );
  return (
    <>
      <header className="flex items-center gap-2">
        <h1>Deliveries</h1>
        {designScope && <Badge variant="outline">Sample data</Badge>}
      </header>
      {children({ query })}
    </>
  );
}
