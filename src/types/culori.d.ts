declare module "culori" {
  export interface CuloriColor {
    mode: string;
    [channel: string]: string | number | undefined;
  }

  export interface CuloriRgb extends CuloriColor {
    mode: "rgb";
    r: number;
    g: number;
    b: number;
    alpha?: number;
  }

  export function parse(color: string): CuloriColor | undefined;
  export function converter(mode: "rgb"): (
    color: CuloriColor | string
  ) => CuloriRgb | undefined;
}
