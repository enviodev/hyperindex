import assert from "node:assert/strict";
import { test } from "node:test";
import { dropInferredNames } from "../src/vendoring.ts";

test("dropInferredNames drops the __name wrappers whose name JS gives the function itself, and keeps the others", () => {
  const bundled = [
    'function a(){}__name(a,"a");',
    // Renamed by bundling: the wrapper restores the package's name.
    'function a2(){}__name(a2,"a");',
    'var B2=class{static{__name(this,"B")}};__name(B2,"B");',
    'class N{static name="other"}__name(N,"N");',
    'function c(){let d=__name(()=>1,"d"),e={f:__name(()=>2,"f"),"s":__name(()=>3,"s"),g:__name(()=>4,"h")};',
    'x=__name(function(){},"x");y=__name(function z(){},"y");',
    'use(__name(()=>5,"i"));return __name(()=>6,"j")}__name(c,"c");',
  ].join("");
  assert.equal(
    dropInferredNames(bundled),
    [
      "function a(){}",
      'function a2(){}__name(a2,"a");',
      'var B2=class{static{__name(this,"B")}};__name(B2,"B");',
      'class N{static name="other"}__name(N,"N");',
      'function c(){let d=()=>1,e={f:()=>2,"s":()=>3,g:__name(()=>4,"h")};',
      'x=function(){};y=__name(function z(){},"y");',
      'use(__name(()=>5,"i"));return __name(()=>6,"j")}',
    ].join(""),
  );
});
