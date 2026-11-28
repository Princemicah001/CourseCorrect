const fs = require('fs');
const mats = JSON.parse(fs.readFileSync('data/materials.json','utf8'));
const insts = {};
const unitNames = {};
for (const m of mats) {
  unitNames[m.unitCode] = m.unitName || m.unitCode;
  const i = m.institution || 'University Examination Board';
  if (!insts[i]) insts[i] = {};
  const f = m.faculty || 'General';
  if (!insts[i][f]) insts[i][f] = {};
  const d = m.department || 'General Department';
  if (!insts[i][f][d]) insts[i][f][d] = {};
  if (!insts[i][f][d][m.unitCode]) insts[i][f][d][m.unitCode] = m.unitName || m.unitCode;
}
const tree = [];
for (const [instName, facs] of Object.entries(insts)) {
  const instNode = { id: slug(instName), name: instName, faculties: [] };
  for (const [facName, depts] of Object.entries(facs)) {
    const facNode = { id: slug(facName), name: facName, departments: [] };
    for (const [deptName, units] of Object.entries(depts)) {
      const deptNode = { id: slug(deptName), name: deptName, units: Object.entries(units).map(([code, name]) => ({ code, name })) };
      facNode.departments.push(deptNode);
    }
    instNode.faculties.push(facNode);
  }
  tree.push(instNode);
}
fs.writeFileSync('data/hierarchy.json', JSON.stringify(tree, null, 2));
console.log('Wrote data/hierarchy.json with', tree.length, 'institutions');
function slug(s){return String(s).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');}
