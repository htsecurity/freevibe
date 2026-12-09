export function splitEvents(buffer) {
    const normalized = buffer.replace(/\r\n/gu, "\n");
    const blocks = normalized.split("\n\n");
    const rest = blocks.pop() ?? "";
    const datas = blocks.flatMap((block) => block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart()));
    return { datas, rest };
}
