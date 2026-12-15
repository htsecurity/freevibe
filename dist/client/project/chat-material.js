export const emptyBundle = () => ({ images: [], blocks: [] });
export const notEmpty = (b) => b.images.length > 0 || b.blocks.length > 0;
export function attachTo(target) {
    return target.setup ? {} : { to: target.who, ...(target.model ? { model: target.model } : {}) };
}
export function sameDestination(bundle, target) {
    return !bundle.to || bundle.to === target.who && bundle.model === target.model;
}
export const foldable = (text) => text.length >= 1000 || text.split(/\r?\n/u, 13).length >= 12;
export const linesOf = (text) => text.split(/\r?\n/u).length;
// Finder and other native sources can expose both pixels and an absolute path.
export function clipboardText(text, files) {
    const value = text.trim();
    if (!value || !files.length)
        return !!value;
    const names = new Set(files.map(f => f.name));
    return value.split(/\r?\n/u).every(line => {
        const item = line.trim();
        return !names.has(item) && !/^(?:data:image\/|file:\/\/|\/(?![/*])|[a-z]:[\\/]|\\\\)/iu.test(item);
    });
}
