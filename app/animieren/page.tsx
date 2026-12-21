import { Suspense } from "react";
import { AnimateSwitch } from "./AnimateSwitch";

export default function AnimatePage() {
  return (
    <Suspense>
      <AnimateSwitch />
    </Suspense>
  );
}
