import type { Metadata } from "next";
import DemoLab from "@/components/DemoLab";
import { SITE_NAME, shareMetadata } from "@/lib/site";

const title = "See how it works";
const description =
  "Alice and Bob chat side by side in one tab with PrivateChat's real encryption code, next to what the server receives. Swap a key on the server and watch the safety numbers stop matching. No account, no network.";

export const metadata: Metadata = {
  title,
  description,
  ...shareMetadata({
    title: `${title} · ${SITE_NAME}`,
    description,
    path: "/demo",
  }),
};

export default function DemoPage() {
  return <DemoLab />;
}
