/** Re-renders a part of the page only when its data (or the language) changed, so polls don't churn the DOM. */
const keys = new Map();
export function renderSlice(name, data, render) {
    const key = JSON.stringify(data);
    if (keys.get(name) === key)
        return;
    keys.set(name, key);
    render(data);
}
