function step(i: i32, key: string, action: string, cap: i32): string {
  begin(i,key,action,cap)
  return finish(i,key)
}
function round(id: string): string {
  const shift = "0123456789abcdef".indexOf(id.charAt(0))
  const cap = id.charAt(1) == "0" ? 150 : 1000
  let result = "["
  for (let n = 0; n < 3; n++) {
    const i = (shift + n) % 3
    const key = "test:global:" + id + ":public:arm" + i.toString() + ":r1:v1:utf8"
    const next = "test:global:" + id + ":public:arm" + i.toString() + ":r2:v1:utf8"
    let rows = "[" + step(i,key,"seed",cap)
    const owner = begin(i,key,"stale",cap)
    let follower = "null"
    if (owner == "miss" || owner == "revalidate") {
      follower = step(i+3,key,"peer",cap)
    }
    rows += "," + finish(i,key) + "," + follower + "," + step(i,key,"verify",cap)
    rows += "," + step(i,key,"missing",cap)
    for (let j = 0; j < 2; j++) {
      const other = key + j.toString()
      rows += "," + step(i,other,"seed",cap) + "," + step(i,other,j == 0 ? "deny" : "change",cap)
    }
    rows += "," + step(i,next,"cold",cap) + "," + step(i,next,"fresh",cap) + "]"
    result += (n == 0 ? "" : ",") + rows
  }
  return result + "]"
}
