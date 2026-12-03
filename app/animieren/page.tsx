import { Suspense } from "react";
import { AnimateForm } from "./AnimateForm";

export default function AnimatePage() {
  return (
    <Suspense>
      <AnimateForm />
    </Suspense>
  );
}
