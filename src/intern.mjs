/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 字符串去重池。
 *
 * 为什么需要：几个字段的重复率高得离谱 —— 标签 445 万次出现只有 19.5 万种
 * （22.8 : 1），`author_id` 191 : 1，`type` 只有 4 种。V8 **不会**自动合并
 * `JSON.parse` 出来的字符串，同一个标签因此在堆上存成几万份副本，每份自带
 * 一份内容和约 16 字节的字符串头。
 *
 * 为什么这样做不会改变行为：JS 里字符串是原始值，`===`、`Map`/`Set` 的键、
 * `includes`、`JSON.stringify` 全部按**值**比较，没有任何办法观察到两个相同字符串
 * 是不是同一个对象。所以「换成一个内容相同的实例」在语义上是空操作 ——
 * 某条代码路径漏了不做，结果也只是多占一点内存，不会造成任何功能异常。
 *
 * 只在**低基数**字段上用：`title` 的重复比只有 1.3 : 1，进池子反而让池子膨胀，
 * 得不偿失（见 db.mjs 的 INTERN_FIELDS）。
 */
export function createStringPool() {
  /** 键值同存：`Map.get` 拿到的是 value，不是 key，所以必须 `set(s, s)`。 */
  const pool = new Map();

  return function intern(value) {
    if (typeof value !== 'string' || value === '') return value;
    const known = pool.get(value);
    if (known !== undefined) return known;
    pool.set(value, value);
    return value;
  };
}

/**
 * 进程内共享的那一个。
 *
 * 读库（db.mjs 的 toRecord）和抓取（pixiv.mjs 的 extractTags）都过它，
 * 同一个标签在整个进程里只留一份。池子随进程存活，条目数由「不同标签有多少种」
 * 决定（当前约 19.5 万），不会因为反复读取而增长。
 */
export const internString = createStringPool();
