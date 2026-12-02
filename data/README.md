# backend/data

| ไฟล์ | คืออะไร | มาจากไหน |
|---|---|---|
| `customers.json` | **Master ลูกค้า** — ลูกค้า 1 แถวต่อ `cust_no` (ที่ที่รถไปส่งจริง ไม่ใช้ `delivery_location` แล้ว) พร้อมพิกัดและรัศมี geofence | รายชื่อจาก `[ScadaReport].[dbo].[SOI8_DEL_FNISP_DATA]` `where mot_name <> 'customer'` (อ่านอย่างเดียว ผ่าน endpoint export ประวัติของ SOI8) · พิกัดจาก OpenStreetMap Nominatim |
| `soi8_day.json` | แผนงานหนึ่งวันจริงที่ใช้เป็น mockup — รถ, FO, invoice (`docs[].customerCode` = cust_no) · FO หนึ่งใบแยกเป็นจุดแวะตามลูกค้าในใบส่งของ | วันที่ 2026-11-13 ในตารางเดียวกัน (อ่านอย่างเดียว) |

## พิกัดลูกค้า (`geoSource`)

| ค่า | ความหมาย |
|---|---|
| `osm` | เจอโรงงาน/อาคารชื่อตรงกันใน OpenStreetMap ห่างจากนิคมของมันไม่เกิน 25 กม. |
| `area` | หาไม่เจอ — ใช้จุดกลางของพื้นที่ (เช่น อมตะนคร) กระจายออกเล็กน้อยไม่ให้หมุดทับกัน **เป็นตำแหน่งโดยประมาณ ควรแก้ในหน้า Master** |
| `manual` | มีคนแก้ตำแหน่งในหน้า Master แล้ว |
| `none` | ไม่มีตำแหน่งเลย |

ข้อมูลพิกัดจาก OpenStreetMap © OpenStreetMap contributors, ODbL — ต้องคงเครดิตนี้ไว้เมื่อนำไปใช้

แก้รัศมี/ตำแหน่งได้จากหน้า **ลูกค้า** ในแดชบอร์ด (บันทึกลง `customers.json` ทันที และ geofence ใช้ค่าใหม่ทันที)

สร้าง `customers.json` ใหม่จากไฟล์ export ประวัติของ SOI8: `node tools/build-customer-master.mjs <history.xlsx>` แล้ว `node tools/compute-distances.mjs`
— ลูกค้าที่มีอยู่แล้วเก็บตำแหน่ง/รัศมีเดิม ลูกค้าใหม่หาจาก OpenStreetMap (cache ใน `geocode-cache.json`) ถ้าไม่เจอใช้ตำแหน่งโดยประมาณ (`area`)
