const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const http=require('node:http');
const express=require('express');
const sharp=require('sharp');
process.env.JWT_SECRET='access-validation-tests-private-secret-at-least-32';
process.env.SEPAY_BANK='MBBank';
process.env.SEPAY_ACCOUNT_NUMBER='0123456789';
process.env.SEPAY_API_TOKEN='api-token-test-only-PRIVATE123';
const auth=require('../src/config/auth');
const {createAuthMiddleware}=require('../src/middleware/authMiddleware');
const validation=require('../src/security/validation');
const orderSecurity=require('../src/services/orderSecurityService');
const {publicAsset,escapeHtml}=require('../src/security/output');
const {normalizeImage}=require('../src/middleware/avatarUpload');
const errors=require('../src/middleware/securityErrors');
const headers=require('../src/middleware/securityHeaders');

const goodOrder={paymentMethodId:1,receiverName:'Nguyễn Văn A',receiverPhone:'0901234567',deliveryAddress:'123 đường A',items:[{productId:1,quantity:2}]};
for(const [name,body] of [
    ['negative quantity',{...goodOrder,items:[{productId:1,quantity:-1}]}],
    ['fractional quantity',{...goodOrder,items:[{productId:1,quantity:1.5}]}],
    ['numeric string quantity',{...goodOrder,items:[{productId:1,quantity:'2'}]}],
    ['duplicate products',{...goodOrder,items:[{productId:1,quantity:2},{productId:'1',quantity:3}]}],
    ['empty cart',{...goodOrder,items:[]}],
    ['null item',{...goodOrder,items:[null]}],
    ['object identifier',{...goodOrder,items:[{productId:{id:1},quantity:1}]}],
    ['oversized cart',{...goodOrder,items:Array.from({length:51},(_,i)=>({productId:i+1,quantity:1}))}],
    ['spoofed user',{...goodOrder,userId:99}],
    ['spoofed role',{...goodOrder,role:'admin'}],
    ['spoofed payment method',{...goodOrder,paymentMethodId:2}],
    ['object receiver',{...goodOrder,receiverName:{name:'A'}}],
    ['oversized address',{...goodOrder,deliveryAddress:'x'.repeat(256)}],
]) test(`checkout rejects ${name}`,()=>assert.throws(()=>validation.schemas.order(body),{status:400}));

test('checkout strips display price and canonicalizes identifiers',()=>{
    const result=validation.schemas.order({...goodOrder,items:[{productId:'1',id:'display-id',quantity:2,price:1,name:'untrusted'}]});
    assert.deepEqual(result.items,[{productId:1,quantity:2}]);
});

test('auth/profile validation rejects malformed values, assignment of privileged fields and password truncation',()=>{
    for(const [schema,body] of [
        ['login',{email:['a@example.com'],password:'password'}],
        ['register',{userName:'Name',email:'test@example.com',password:'x'.repeat(73)}],
        ['profile',{name:'Name',IsActive:1}],
        ['profile',{address:{value:'address'}}],
        ['otp',{email:'test@example.com',otp:123456}],
        ['voucher',{code:'TEST',orderAmount:-1}],
        ['voucher',{code:'TEST',orderAmount:'100000'}],
    ]) assert.throws(()=>validation.schemas[schema](body),{status:400});
});

async function authenticate(token,user) {
    const req={headers:{authorization:`Bearer ${token}`}};
    const res={status(code){this.code=code;return this;},json(body){this.body=body;},set(){}};
    let passed=false;
    await createAuthMiddleware({getUser:async()=>{if(user instanceof Error) throw user;return user;}})(req,res,()=>{passed=true;});
    return {passed,code:res.code,req};
}
test('account lock, deletion and password change revoke existing JWTs on the next request',async()=>{
    const token=auth.signToken({userId:1,role:'admin'},'old-hash');
    const active=await authenticate(token,{UserId:1,IsActive:1,PasswordHash:'old-hash'});
    assert.equal(active.passed,true);assert.deepEqual(active.req.user,{userId:1});
    for(const user of [undefined,{UserId:1,IsActive:0,PasswordHash:'old-hash'},{UserId:1,IsActive:1,PasswordHash:'new-hash'}]) {
        const result=await authenticate(token,user);assert.equal(result.passed,false);assert.equal(result.code,401);
    }
    assert.equal((await authenticate(auth.signToken({userId:1}),{UserId:1,IsActive:1,PasswordHash:'old-hash'})).code,401);
    assert.equal((await authenticate(token,new Error('database-password'))).code,503);
    assert.equal((await authenticate(auth.signToken({userId:{id:1}},'old-hash'),{})).code,401);
});

test('server prices, stock locks and authenticated owner determine the order',async()=>{
    const calls=[];
    const c={execute:async(sql,args)=>{
        calls.push({sql,args});
        if(sql.startsWith('SELECT UserId, IsActive')) return [[{UserId:7,IsActive:1}]];
        if(sql.startsWith('SELECT FoodId')) return [[{FoodId:1,BasePrice:'25000.00',Stock:3,IsActive:1}]];
        if(sql.startsWith('INSERT INTO Orders')) return [{insertId:12}];
        return [{affectedRows:1}];
    }};
    const result=await orderSecurity.createOrder(c,7,validation.schemas.order({...goodOrder,items:[{productId:1,quantity:2,price:1}]}));
    assert.equal(result.totalAmount,65000); // 2 × 25.000 + 15.000 delivery
    assert.match(calls[0].sql,/FOR UPDATE/);
    const insert=calls.find(c=>c.sql.startsWith('INSERT INTO Orders'));
    assert.equal(insert.args[1],7);assert.equal(insert.args[2],65000);assert.equal(insert.args[3],1);
    assert.match(calls.find(c=>c.sql.startsWith('UPDATE Food')).sql,/Stock >= \?/);
});

test('delivery fee: 15.000 below 200.000 of goods, free from 200.000 (before voucher), never on reservations',async()=>{
    const order=async(price,qty,voucher)=>{
        const c={execute:async sql=>{
            if(sql.startsWith('SELECT UserId, IsActive')) return [[{UserId:7,IsActive:1}]];
            if(sql.startsWith('SELECT FoodId')) return [[{FoodId:1,BasePrice:String(price),Stock:99,IsActive:1}]];
            if(sql.startsWith('SELECT DiscountAmount')) return [[voucher]];
            return [{insertId:12,affectedRows:1}];
        }};
        return (await orderSecurity.createOrder(c,7,validation.schemas.order({...goodOrder,voucherId:voucher?1:undefined,items:[{productId:1,quantity:qty}]}))).totalAmount;
    };
    assert.equal(orderSecurity.SHIPPING_FEE,15000);assert.equal(orderSecurity.FREE_SHIPPING_FROM,200000);
    assert.equal(await order(5000,1),20000);
    assert.equal(await order(199999,1),214999);
    assert.equal(await order(200000,1),200000);
    // Same as the app: free shipping is judged on goods before the voucher; fee is added after it.
    assert.equal(await order(100000,2,{DiscountAmount:'50000',DiscountPercentage:'0',MinOrderAmount:'0'}),150000);
    assert.equal(await order(10000,1,{DiscountAmount:'50000',DiscountPercentage:'0',MinOrderAmount:'0'}),15000);
    // WELCOME10-style percentage: 2 × 30.000 = 60.000, -10% = 6.000 (what /api/vouchers/validate shows), +15.000 ship.
    assert.equal(await order(30000,2,{DiscountAmount:'0.00',DiscountPercentage:'10.00',MinOrderAmount:'50000.00'}),69000);
    await assert.rejects(order(20000,2,{DiscountAmount:'0.00',DiscountPercentage:'10.00',MinOrderAmount:'50000.00'}),{status:400});
});

test('server fixes reservation deposit and ignores client amount',async()=>{
    const c={execute:async(sql)=>sql.startsWith('SELECT UserId, IsActive') ? [[{UserId:7,IsActive:1}]] : [{insertId:1,affectedRows:1}]};
    const input=validation.schemas.payment({type:'reservation',amount:1});
    assert.equal((await orderSecurity.createOrder(c,7,input)).totalAmount,100000);
});

test('inactive product and concurrent stock loss cannot create a successful checkout',async()=>{
    for(const active of [0,1]) {
        const c={execute:async(sql)=>{
            if(sql.startsWith('SELECT UserId, IsActive')) return [[{UserId:7,IsActive:1}]];
            if(sql.startsWith('SELECT FoodId'))return [[{FoodId:1,BasePrice:25000,Stock:2,IsActive:active}]];
            if(sql.startsWith('INSERT INTO Orders'))return [{insertId:1}];
            return [{affectedRows:0}];
        }};
        await assert.rejects(orderSecurity.createOrder(c,7,validation.schemas.order(goodOrder)));
    }
});

test('transaction releases and rolls back on failure, including connection acquisition failure',async()=>{
    const steps=[];
    const c={beginTransaction:async()=>steps.push('begin'),commit:async()=>steps.push('commit'),rollback:async()=>steps.push('rollback'),release:()=>steps.push('release')};
    await assert.rejects(orderSecurity.transaction({getConnection:async()=>c},async()=>{throw new Error('failed');}));
    assert.deepEqual(steps,['begin','rollback','release']);
    await assert.rejects(orderSecurity.transaction({getConnection:async()=>{throw new Error('unavailable');}},async()=>{}));
});

function cancellationDb({owner=7,state=1,paid=false}={}) {
    let restores=0;
    const c={execute:async(sql,args)=>{
        if(sql.startsWith('SELECT OrderId,OrderCode')) {
            assert.match(sql,/UserId = \? FOR UPDATE/);
            return [[...(args[1]===owner ? [{OrderId:12,OrderCode:'ORDTEST',StatusId:state,PaymentMethodId:paid?2:1}] : [])]];
        }
        if(sql.startsWith('SELECT OrderId,UserId')) return [[{OrderId:12,UserId:owner,StatusId:state,PaymentMethodId:2}]];
        if(sql.startsWith('SELECT State'))return [[{State:'paid'}]];
        if(sql.startsWith('UPDATE Orders')){state=4;return [{affectedRows:1}];}
        if(sql.startsWith('SELECT FoodId,Quantity'))return [[{FoodId:1,Quantity:2}]];
        if(sql.startsWith('UPDATE Food'))restores++;
        return [{affectedRows:1}];
    }};
    return {c,restores:()=>restores};
}
test('order cancellation rejects another owner and paid orders; replay restores stock only once',async()=>{
    let db=cancellationDb();
    await assert.rejects(orderSecurity.cancelOrder(db.c,9,12),{status:404});assert.equal(db.restores(),0);
    await orderSecurity.cancelOrder(db.c,7,12);assert.equal(db.restores(),1);
    await assert.rejects(orderSecurity.cancelOrder(db.c,7,12),{status:409});assert.equal(db.restores(),1);
    db=cancellationDb({paid:true});await assert.rejects(orderSecurity.cancelOrder(db.c,7,12),{status:409});assert.equal(db.restores(),0);
});

const CODE='QLDU0123456789ABCDEF';
function paymentDb({state:initial='pending',status:initialStatus=1,total='50000.00',userId=7}={}) {
    let state=initial,status=initialStatus,restores=0,txNo=null;const txs=new Map();
    const order={OrderId:12,UserId:userId,OrderCode:CODE,TotalAmount:total,PaymentMethodId:2};
    const c={execute:async(sql,args)=>{
        if(sql.startsWith('SELECT OrderId,UserId,OrderCode'))return [(sql.includes('OrderCode = ?')?args[0]===CODE:Number(args[0])===12)?[{...order,StatusId:status}]:[]];
        if(sql.startsWith('SELECT State'))return [[{State:state}]];
        if(sql.startsWith('SELECT COALESCE(SUM(Amount)'))return [[{Received:[...txs.values()].filter(t=>t.OrderId===args[0]).reduce((s,t)=>s+t.Amount,0)}]];
        if(sql.startsWith('INSERT IGNORE INTO SepayTransactions')){if(txs.has(args[0]))return [{affectedRows:0}];txs.set(args[0],{OrderId:args[1],Amount:args[2]});return [{affectedRows:1}];}
        if(sql.startsWith('UPDATE PaymentTransactions')){if(state!=='pending')return [{affectedRows:0}];state=/State = '(\w+)'/.exec(sql)[1];if(state==='paid')txNo=args[0];return [{affectedRows:1}];}
        if(sql.startsWith('UPDATE Orders SET StatusId = 4')){if(status!==1)return [{affectedRows:0}];status=4;return [{affectedRows:1}];}
        if(sql.startsWith('SELECT FoodId,Quantity'))return [[{FoodId:1,Quantity:2}]];
        if(sql.startsWith('UPDATE Food')){restores++;return [{affectedRows:1}];}
        if(sql.startsWith('UPDATE Vouchers'))return [{affectedRows:0}];
        if(sql.startsWith('SELECT o.OrderId FROM Orders o'))return [state==='pending'&&status===1?[{OrderId:12}]:[]];
        throw new Error('Unexpected query: '+sql.slice(0,60));
    }};
    const pool={getConnection:async()=>({...c,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}})};
    return {c,pool,state:()=>state,status:()=>status,restores:()=>restores,txNo:()=>txNo,txs};
}
const sepay=require('../src/services/sepayService');
const find=content=>sepay.findPaymentCode(content);
const tx=(id,amount,content=`${CODE} chuyen tien`)=>({id,gateway:'MBBank',transferType:'in',transferAmount:amount,content,code:null,referenceCode:'FT1'});
test('SePay code matching tolerates case, spaces and bank-added text but not other prefixes',()=>{
    for(const content of [CODE,`MBVCB.123 ${CODE.toLowerCase()} chuyen tien`,'QLDU 0123 4567 89AB CDEF','ND: QLDU-0123456789ABCDEF.']) assert.equal(find(content),CODE);
    for(const content of ['DH123456789','QLDU0123','',null,'QLDX0123456789ABCDEF']) assert.equal(find(content),null);
    assert.match(sepay.paymentCode(),/^QLDU[0-9A-F]{16}$/);
    assert.match(sepay.paymentCode({...process.env,SEPAY_PAYMENT_PREFIX:'tj'}),/^TJ[0-9A-F]{16}$/);
    for(const p of ['T','TOOLONG','T1','T-J'])assert.equal(sepay.isConfigured({...process.env,SEPAY_PAYMENT_PREFIX:p}),false);
});
const apiRow=(id,amountIn,content=`${CODE} chuyen tien`,account=process.env.SEPAY_ACCOUNT_NUMBER)=>({id:String(id),bank_brand_name:'MBBank',account_number:account,transaction_date:'2026-11-29 10:00:00',amount_out:'0.00',amount_in:amountIn,accumulated:'0.00',transaction_content:content,reference_number:'FT1',code:null,sub_account:null,bank_account_id:'1'});
const fakeFetch=(status,body,headers={})=>{const calls=[];const impl=async(url,init)=>{calls.push({url:new URL(url),init});return {status,ok:status>=200&&status<300,headers:{get:k=>headers[k.toLowerCase()]??null},json:async()=>body};};impl.calls=calls;return impl;};
test('SePay API pull: bearer token, own account only, since_id inclusive, oldest first, decimal amounts',async()=>{
    const f=fakeFetch(200,{status:200,error:null,transactions:[apiRow(12,'1000.00'),apiRow(10,'50000.00'),apiRow(11,'2000.00','x','999999'),apiRow(9,'7.00'),{id:'abc',amount_in:'1.00',account_number:process.env.SEPAY_ACCOUNT_NUMBER}]});
    const txs=await sepay.fetchTransactions({sinceId:10},process.env,f);
    assert.deepEqual(txs.map(t=>[t.id,t.transferType,t.transferAmount]),[[10,'in',50000],[12,'in',1000]]);
    assert.equal(txs[0].content,`${CODE} chuyen tien`);
    const {url,init}=f.calls[0];
    assert.equal(url.origin+url.pathname,'https://my.sepay.vn/userapi/transactions/list');
    assert.equal(url.searchParams.get('since_id'),'10');assert.equal(url.searchParams.get('account_number'),process.env.SEPAY_ACCOUNT_NUMBER);
    assert.equal(init.headers.Authorization,`Bearer ${process.env.SEPAY_API_TOKEN}`);
    const first=fakeFetch(200,{transactions:[]});await sepay.fetchTransactions({dateMin:'2026-11-29 09:55:00'},process.env,first);
    assert.equal(first.calls[0].url.searchParams.get('transaction_date_min'),'2026-11-29 09:55:00');assert.equal(first.calls[0].url.searchParams.has('since_id'),false);
});
test('SePay API pull: rate limit carries a bounded retry delay; errors and malformed bodies never look like "no payments"',async()=>{
    await assert.rejects(sepay.fetchTransactions({sinceId:1},process.env,fakeFetch(429,{},{'x-sepay-userapi-retry-after':'3'})),e=>e.retryAfterMs===3000);
    await assert.rejects(sepay.fetchTransactions({sinceId:1},process.env,fakeFetch(429,{},{'x-sepay-userapi-retry-after':'99999'})),e=>e.retryAfterMs===60000);
    for(const [status,body] of [[401,{error:'x'}],[200,{transactions:null}],[200,null],[500,{}]]) await assert.rejects(sepay.fetchTransactions({sinceId:1},process.env,fakeFetch(status,body)));
    assert.equal(sepay.toTransaction({id:'5',amount_in:'0.00',amount_out:'9.00'}).transferType,'out');
    assert.ok(Number.isNaN(sepay.toTransaction({id:'5',amount_in:'1.50'}).transferAmount));
});
test('outgoing transfers advance the sync cursor but never touch an order',async()=>{
    const db=paymentDb();
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,{...tx(7,50000),transferType:'out'},find),'ignored');
    assert.deepEqual(db.txs.get(7),{OrderId:null,Amount:0});assert.equal(db.state(),'pending');
});
test('sync cursor: none without pending SePay orders, then date of oldest pending order, then last id + 1',async()=>{
    let since=null,last=null;
    const c={execute:async sql=>sql.includes('DATE_FORMAT')?[[{Since:since}]]:[[{LastId:last}]]};
    assert.equal(await orderSecurity.sepaySyncCursor(c),null);
    since='2026-11-29 09:55:00';assert.deepEqual(await orderSecurity.sepaySyncCursor(c),{dateMin:since});
    last='41';assert.deepEqual(await orderSecurity.sepaySyncCursor(c),{sinceId:42});
});
test('SePay QR points at the configured account with the exact remaining amount and code',()=>{
    const info=sepay.transferInfo({orderCode:CODE,totalAmount:'50000.00'},20000);
    assert.equal(info.amount,30000);assert.equal(info.content,CODE);
    const url=new URL(info.qrUrl);
    assert.equal(url.origin+url.pathname,'https://vietqr.app/img');
    assert.deepEqual([url.searchParams.get('acc'),url.searchParams.get('bank'),url.searchParams.get('amount'),url.searchParams.get('des')],[process.env.SEPAY_ACCOUNT_NUMBER,'MBBank','30000',CODE]);
});
test('SePay transaction: exact payment marks paid once; replays and test sends change nothing',async()=>{
    const db=paymentDb();
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(0,50000),find),'ignored');
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,{...tx(99,50000),transferType:'out'},find),'ignored');
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(1,50000),find),'paid');
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(1,50000),find),'duplicate');
    assert.equal(db.state(),'paid');assert.equal(db.txNo(),'SEPAY:1');assert.equal(db.txs.size,2);
});
test('SePay transaction: partial payments accumulate; overpayment is flagged; customer cannot cancel after money arrived',async()=>{
    const db=paymentDb();
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(1,20000),find),'partial');assert.equal(db.state(),'pending');
    await assert.rejects(orderSecurity.cancelSepayOrder(db.c,7,12),{status:409});
    assert.equal(await orderSecurity.expireStalePayments(db.pool,30),0);assert.equal(db.restores(),0);
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(2,40000),find),'overpaid');
    assert.equal(db.state(),'paid');assert.equal(db.txNo(),'SEPAY:2;OVERPAID:10000');
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(3,1000),find),'overpaid');assert.equal(db.txs.size,3);
});
test('SePay transaction: unmatched content is recorded for reconciliation; money after cancel is late, never paid',async()=>{
    const db=paymentDb();
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(1,50000,'chuyen tien tra sua'),find),'unmatched');
    assert.deepEqual(db.txs.get(1),{OrderId:null,Amount:50000});assert.equal(db.state(),'pending');
    await assert.rejects(orderSecurity.cancelSepayOrder(db.c,9,12),{status:404});
    await orderSecurity.cancelSepayOrder(db.c,7,12);
    await assert.rejects(orderSecurity.cancelSepayOrder(db.c,7,12),{status:409});
    assert.equal(db.state(),'failed');assert.equal(db.status(),4);assert.equal(db.restores(),1);
    assert.equal(await orderSecurity.handleSepayTransaction(db.c,tx(2,50000),find),'late');
    assert.equal(db.state(),'failed');assert.equal(db.restores(),1);
});
test('unpaid SePay orders expire once and release stock once',async()=>{
    const db=paymentDb();
    assert.equal(await orderSecurity.expireStalePayments(db.pool,30),1);
    assert.equal(await orderSecurity.expireStalePayments(db.pool,30),0);
    assert.equal(db.state(),'failed');assert.equal(db.restores(),1);
});

test('avatar is decoded and reencoded; HTML masquerading as an image and SVG are rejected',async()=>{
    const input=await sharp({create:{width:2,height:2,channels:3,background:'#ff0000'}}).png().toBuffer();
    const result=await normalizeImage(input);
    assert.equal((await sharp(result).metadata()).format,'webp');
    for(const content of ['<script>alert(1)</script>','<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>']) await assert.rejects(normalizeImage(Buffer.from(content)));
    const large=await sharp({create:{width:4001,height:4001,channels:3,background:'red'}}).png().toBuffer();
    await assert.rejects(normalizeImage(large));
});

test('output escapes HTML and rejects external or traversal asset paths',()=>{
    const req={headers:{host:'attacker.example', 'x-forwarded-proto':'https'}};
    assert.match(publicAsset(req,'/avatars/a.webp'),/^http:\/\/localhost:/);
    for(const p of ['https://attacker.example/a.png','/avatars/../../.env','/avatars/<svg>.png']) assert.equal(publicAsset(req,p),null);
    assert.equal(escapeHtml('<img src=x onerror="alert(1)">'),'&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
});

// Controllers run against a fake pool so HTTP security tests never modify the real database.
let dbCalls=[];
let customDb=null;
const fakePool={execute:async(sql,args)=>{
    dbCalls.push({sql,args});
    if(customDb) return customDb(sql,args);
    if(sql.startsWith('SELECT UserId, IsActive'))return [[{UserId:7,IsActive:1,PasswordHash:'test-hash'}]];
    if(sql.includes('WHERE o.OrderId = ? AND o.UserId = ?')) return [[]];
    throw new Error('Unexpected database call');
}};
fakePool.getConnection=async()=>({execute:fakePool.execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}});
require.cache[require.resolve('../src/config/db')]={id:require.resolve('../src/config/db'),filename:require.resolve('../src/config/db'),loaded:true,exports:fakePool};

async function server(t) {
    const app=express();app.use(headers);app.use(express.json({limit:'1kb'}));
    app.use('/api/orders',require('../src/routes/orderRoutes'));
    app.use('/api/food', (req,res,next)=>{if(req.path==='/') return validation.foodQuery(req,res,next);next();}, (req,res)=>res.json({ok:true}));
    app.use('/api/sepay',require('../src/routes/sepayRoutes'));
    app.post('/validate',validation.validate('profile'),(req,res)=>res.json(req.body));
    app.use(errors);
    const s=http.createServer(app);
    await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
    t.after(async()=>{s.closeAllConnections();await new Promise(resolve=>s.close(resolve));});
    return {base:`http://127.0.0.1:${s.address().port}`,token:auth.signToken({userId:7},'test-hash')};
}
test('HTTP enforces login, object ownership, pagination, malformed JSON and bounded payloads',async t=>{
    const {base,token}=await server(t);dbCalls=[];
    assert.equal((await fetch(base+'/api/orders/12')).status,401);
    assert.equal((await fetch(base+'/api/orders/12',{headers:{Authorization:`Bearer ${token}`}})).status,404);
    const query=dbCalls.find(c=>c.sql.includes('WHERE o.OrderId = ? AND o.UserId = ?'));
    assert.deepEqual(query.args,['12',7]);
    assert.equal((await fetch(base+'/api/orders/not-an-id',{headers:{Authorization:`Bearer ${token}`}})).status,400);
    for(const query of ['limit=-1','limit=101','page=1abc','search[x]=hello','page=2&page=3']) assert.equal((await fetch(base+'/api/food?'+query)).status,400);
    const bad=await fetch(base+'/validate',{method:'POST',headers:{'Content-Type':'application/json'},body:'{broken'});
    assert.equal(bad.status,400);assert.ok(!(await bad.text()).includes('SyntaxError'));
    assert.equal((await fetch(base+'/validate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'x'.repeat(2000)})})).status,413);
});
test('HTTP SePay status requires login and only exposes the owner order',async t=>{
    const {base,token}=await server(t);
    assert.equal((await fetch(base+'/api/sepay/orders/12')).status,401);
    customDb=async(sql,args)=>{
        if(sql.startsWith('SELECT UserId, IsActive'))return [[{UserId:7,IsActive:1,PasswordHash:'test-hash'}]];
        if(sql.startsWith('SELECT o.OrderId,o.OrderCode'))return [Number(args[0])===12&&args[1]===7?[{OrderId:12,OrderCode:CODE,TotalAmount:'50000.00',StatusId:1,State:'pending'}]:[]];
        if(sql.startsWith('SELECT COALESCE'))return [[{Received:20000}]];
        if(sql.includes('DATE_FORMAT'))return [[{Since:null}]]; // no pending order → status must not call SePay
        throw new Error('Unexpected query');
    };
    try {
        const auth={headers:{Authorization:`Bearer ${token}`}};
        const res=await fetch(base+'/api/sepay/orders/12',auth);assert.equal(res.status,200);
        const data=await res.json();assert.equal(data.received,20000);assert.equal(data.transfer.amount,30000);assert.equal(data.transfer.content,CODE);
        assert.equal((await fetch(base+'/api/sepay/orders/13',auth)).status,404);
        assert.equal((await fetch(base+'/api/sepay/orders/abc',auth)).status,400);
    } finally { customDb=null; }
});


test('background job never expires orders when SePay could not be read, and pays before expiring when it can',async()=>{
    const controller=require('../src/controllers/sepayController');
    const sepayService=require('../src/services/sepayService');
    const realFetch=sepayService.fetchTransactions;
    const db=paymentDb();
    customDb=(sql,args)=>{
        if(sql.includes('DATE_FORMAT'))return [[{Since:'2026-11-29 09:55:00'}]];
        if(sql.startsWith('SELECT MAX(TransactionId)'))return [[{LastId:null}]];
        return db.c.execute(sql,args);
    };
    try {
        sepayService.fetchTransactions=async()=>{throw new Error('SEPAY_API_500');};
        await assert.rejects(controller.tick());
        assert.equal(db.state(),'pending');assert.equal(db.restores(),0);
        sepayService.fetchTransactions=async cursor=>{assert.deepEqual(cursor,{dateMin:'2026-11-29 09:55:00'});return [tx(21,50000)];};
        await controller.tick();
        assert.equal(db.state(),'paid');assert.equal(db.restores(),0);
    } finally { sepayService.fetchTransactions=realFetch;customDb=null; }
});

test('cart increment includes owner and atomically rejects concurrent stock or quantity overflow',async()=>{
    dbCalls=[];
    customDb=async(sql)=>{
        if(sql.startsWith('SELECT UserId, IsActive')) return [[{UserId:7,IsActive:1}]];
        if(sql.startsWith('SELECT FoodId')) return [[{FoodId:1,Stock:10,IsActive:1}]];
        if(sql.startsWith('SELECT GioHangId')) return [[{GioHangId:3,Quantity:1}]];
        if(sql.startsWith('UPDATE GioHang')) return [{affectedRows:0}];
        throw new Error('Unexpected query');
    };
    try {
        const res={status(code){this.code=code;return this;},json(body){this.body=body;}};
        await require('../src/controllers/cartController').addToCart({body:{productId:1,quantity:2},user:{userId:7}},res,(error)=>{res.code=error.status;});
        assert.equal(res.code,409);
        const update=dbCalls.find(c=>c.sql.startsWith('UPDATE GioHang'));
        assert.match(update.sql,/g.UserId = \?/);assert.match(update.sql,/LEAST\(99, f.Stock\)/);
        assert.deepEqual(update.args,[2,3,7,2]);
    } finally {customDb=null;}
});


test('checkout refuses a closed account before inventory reads or writes',async()=>{
    const queries=[];
    const c={execute:async(sql)=>{queries.push(sql);return [[{UserId:7,IsActive:0}]];}};
    await assert.rejects(orderSecurity.createOrder(c,7,validation.schemas.order(goodOrder)),{status:401});
    assert.equal(queries.length,1);
    assert.match(queries[0],/FROM Users .*FOR UPDATE/);
});
