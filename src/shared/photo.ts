import { encodePng } from '../domain/png';

/** A generated placeholder portrait. No real faces anywhere in this project. */
export function demoPhoto(applicantNo: number, version: number) {
  const tone = 60 + ((applicantNo * 37 + version * 91) % 150);
  return encodePng(90, 110, (x, y) => {
    const head = (x - 45) ** 2 + (y - 40) ** 2 < 22 ** 2;
    const body = y > 68 && Math.abs(x - 45) < 12 + (y - 68);
    return head || body ? tone : 225 - (version % 2) * 40;
  });
}
