// The Worker build imports each generated widget HTML file as a string with ?raw.
declare module "*?raw" {
  const html: string;
  export default html;
}
