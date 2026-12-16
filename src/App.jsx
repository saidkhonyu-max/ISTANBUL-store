import React, { useEffect, useMemo, useState } from "react";
import { supabase, isConfigured } from "./supabase";
import { Plus, Search, LogOut, Shirt, Package, ImagePlus, Pencil, Trash2, X, Boxes, MapPin, ArrowLeft, ArrowRight, Heart, ShoppingBag, History, SlidersHorizontal, Home, UserRound, Chrome } from "lucide-react";

const SIZES = ["XS", "S", "M", "L", "XL", "XXL", "ONE SIZE"];
const money = (v) => new Intl.NumberFormat("ru-RU").format(Number(v || 0));


async function prepareProductImage(file) {
  if (!file || !file.type.startsWith("image/")) {
    throw new Error("Выбери файл изображения.");
  }

  let bitmap;
  try {
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file);
      } catch {
        bitmap = null;
      }
    }
    if (!bitmap) {
      bitmap = await new Promise((resolve, reject) => {
        const image = new Image();
        const url = URL.createObjectURL(file);
        image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Формат фото не поддерживается браузером. Пропускаю файл; лучше использовать JPG или PNG.")); };
        image.src = url;
      });
    }

    const maxSide = 1800;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Не удалось обработать фото в браузере.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        result => result ? resolve(result) : reject(new Error("Не удалось сжать фото. Попробуй другое изображение.")),
        "image/jpeg",
        0.82
      );
    });

    const safeName = (file.name || "product").replace(/\.[^.]+$/, "");
    return new File([blob], `${safeName}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
  } finally {
    if (bitmap && typeof bitmap.close === "function") bitmap.close();
  }
}


async function readZipImages(file) {
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  const decoder = new TextDecoder("utf-8");
  let end = -1;
  for (let i = Math.max(0, buffer.byteLength - 65557); i <= buffer.byteLength - 22; i++) {
    if (view.getUint32(i, true) === 0x06054b50) end = i;
  }
  if (end < 0) throw new Error("Не найден ZIP-архив. Создай обычный ZIP и попробуй снова.");
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const images = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const nameBytes = new Uint8Array(buffer, cursor + 46, nameLength);
    const name = decoder.decode(nameBytes);
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/") || !/\.(jpe?g|png|webp|gif|heic)$/i.test(name)) continue;
    if (flags & 1) throw new Error("ZIP защищён паролем. Убери пароль и создай архив заново.");
    if (view.getUint32(localOffset, true) !== 0x04034b50) continue;
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.slice(start, start + compressedSize);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8 && typeof DecompressionStream !== "undefined") {
      data = await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
    } else {
      throw new Error("Этот ZIP использует неподдерживаемый способ сжатия. Создай обычный ZIP на iPhone или компьютере.");
    }
    const ext = name.split(".").pop().toLowerCase();
    const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : ext === "heic" ? "image/heic" : "image/jpeg";
    const filename = name.split("/").pop();
    images.push(new File([data], filename, { type: mime }));
  }
  if (!images.length) throw new Error("В ZIP не найдено фотографий JPG, PNG, WEBP, GIF или HEIC.");
  return images;
}

export default function App() {
  const [page, setPage] = useState("store");
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [products, setProducts] = useState([]);
  const [variants, setVariants] = useState({});
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState(null);
  const isAdmin = Boolean(session && session.user?.app_metadata?.provider !== "google");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("Все");
  const [favoriteIds, setFavoriteIds] = useState(() => JSON.parse(localStorage.getItem("istanbul-favorites") || "[]"));
  const [cart, setCart] = useState(() => JSON.parse(localStorage.getItem("istanbul-cart") || "[]"));
  const [orderHistory, setOrderHistory] = useState(() => JSON.parse(localStorage.getItem("istanbul-orders") || "[]"));
  const [selectedSize, setSelectedSize] = useState("");
  const [sizeFilter, setSizeFilter] = useState("Все размеры");
  const [sortOrder, setSortOrder] = useState("newest");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState("");
  const [importProgress, setImportProgress] = useState("");
  const [importing, setImporting] = useState(false);
  const [draft, setDraft] = useState(emptyDraft());

  function emptyDraft() {
    return { name: "", category: "Одежда", description: "", price: "", image: null, sizes: Object.fromEntries(SIZES.map(s => [s, 0])) };
  }

  async function loadProducts() {
    if (!isConfigured) { setLoading(false); return; }
    setLoading(true);
    const { data, error } = await supabase.from("products").select("*, product_variants(*)").eq("active", true).order("created_at", { ascending: false });
    if (error) setError(error.message);
    else {
      setProducts(data || []);
      const map = {};
      (data || []).forEach(p => { map[p.id] = p.product_variants || []; });
      setVariants(map);
    }
    setLoading(false);
  }

  useEffect(() => {
    if (!isConfigured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, s) => { setSession(s); if (s?.user?.app_metadata?.provider === "google") setPage("account"); });
    loadProducts();
    return () => listener.subscription.unsubscribe();
  }, []);

  const categories = useMemo(() => ["Все", ...new Set(products.map(p => p.category).filter(Boolean))], [products]);
  const filtered = products.filter(p =>
    (category === "Все" || p.category === category) &&
    (p.name || "").toLowerCase().includes(search.toLowerCase()) &&
    (!minPrice || Number(p.price) >= Number(minPrice)) &&
    (!maxPrice || Number(p.price) <= Number(maxPrice)) &&
    (sizeFilter === "Все размеры" || (p.product_variants || []).some(v => v.size === sizeFilter && Number(v.stock) > 0))
  ).sort((a,b) => sortOrder === "price-low" ? Number(a.price)-Number(b.price) : sortOrder === "price-high" ? Number(b.price)-Number(a.price) : sortOrder === "name" ? a.name.localeCompare(b.name, "ru") : new Date(b.created_at)-new Date(a.created_at));

  useEffect(() => { localStorage.setItem("istanbul-favorites", JSON.stringify(favoriteIds)); }, [favoriteIds]);
  useEffect(() => { localStorage.setItem("istanbul-cart", JSON.stringify(cart)); }, [cart]);
  useEffect(() => { localStorage.setItem("istanbul-orders", JSON.stringify(orderHistory)); }, [orderHistory]);
  const toggleFavorite = id => setFavoriteIds(old => old.includes(id) ? old.filter(x=>x!==id) : [...old,id]);
  const addToCart = (product,size="") => {
    if (!size) { setError("Сначала выбери размер."); return; }
    setCart(old => { const key=product.id+":"+size; const found=old.find(x=>x.key===key); return found ? old.map(x=>x.key===key?{...x,quantity:x.quantity+1}:x) : [...old,{key,productId:product.id,name:product.name,image_url:product.image_url,price:Number(product.price||0),size,quantity:1}]; });
    setError("");
  };
  const changeCartQty=(key,delta)=>setCart(old=>old.map(x=>x.key===key?{...x,quantity:Math.max(1,x.quantity+delta)}:x));
  const removeCartItem=key=>setCart(old=>old.filter(x=>x.key!==key));
  const cartTotal=cart.reduce((sum,x)=>sum+x.price*x.quantity,0);
  const favoriteProducts=products.filter(p=>favoriteIds.includes(p.id));
  const completeOrder=()=>{if(!cart.length)return;const order={id:"IST-"+Date.now().toString().slice(-8),date:new Date().toISOString(),items:cart,total:cartTotal,status:"Ожидает подтверждения"};setOrderHistory(old=>[order,...old]);setCart([]);setPage("orders");};

  async function signIn(e) {
    e.preventDefault(); setError("");
    const form = new FormData(e.currentTarget);
    const { error } = await supabase.auth.signInWithPassword({
      email: form.get("email"), password: form.get("password")
    });
    if (error) setError(error.message);
  }

  async function signInGoogle() {
    setError("");
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin } });
    if (error) setError(error.message);
  }

  async function signOut() { await supabase.auth.signOut(); setPage("store"); }

  function openNew() { setEditing(null); setDraft(emptyDraft()); setModal(true); }
  function openEdit(p) {
    const sizes = Object.fromEntries(SIZES.map(s => [s, 0]));
    (p.product_variants || []).forEach(v => { sizes[v.size] = v.stock; });
    setEditing(p); setDraft({ name: p.name, category: p.category || "Одежда", description: p.description || "", price: p.price, image: null, image_url: p.image_url || "", sizes });
    setModal(true);
  }

  async function saveProduct(e) {
    e.preventDefault(); setError("");
    if (!draft.name.trim() || !draft.price) { setError("Укажи название и цену товара."); return; }
    let imageUrl = draft.image_url || null;
    if (draft.image) {
      try {
        const preparedImage = await prepareProductImage(draft.image);
        const path = `${crypto.randomUUID()}.jpg`;
        const { error: uploadError } = await supabase.storage
          .from("product-images")
          .upload(path, preparedImage, {
            upsert: false,
            contentType: "image/jpeg",
            cacheControl: "3600"
          });
        if (uploadError) {
          setError(`Не удалось загрузить фото: ${uploadError.message}`);
          return;
        }
        const { data } = supabase.storage.from("product-images").getPublicUrl(path);
        imageUrl = data.publicUrl;
      } catch (imageError) {
        setError(imageError?.message || "Не удалось обработать фотографию.");
        return;
      }
    }
    const payload = { name: draft.name.trim(), category: draft.category, description: draft.description, price: Number(draft.price), image_url: imageUrl, active: true };
    let productId = editing?.id;
    if (editing) {
      const { error } = await supabase.from("products").update(payload).eq("id", productId);
      if (error) { setError(error.message); return; }
      const { error: delError } = await supabase.from("product_variants").delete().eq("product_id", productId);
      if (delError) { setError(delError.message); return; }
    } else {
      const { data, error } = await supabase.from("products").insert(payload).select().single();
      if (error) { setError(error.message); return; }
      productId = data.id;
    }
    const rows = Object.entries(draft.sizes).map(([size, stock]) => ({ product_id: productId, size, stock: Number(stock || 0) }));
    const { error: variantError } = await supabase.from("product_variants").insert(rows);
    if (variantError) { setError(variantError.message); return; }
    setModal(false); await loadProducts(); if (editing && selectedProduct?.id === productId) { const { data: refreshed } = await supabase.from("products").select("*, product_variants(*)").eq("id", productId).single(); if (refreshed) setSelectedProduct(refreshed); }
  }


  async function importZip(e) {
    const archive = e.target.files?.[0];
    e.target.value = "";
    if (!archive) return;
    setError("");
    setImporting(true);
    setImportProgress("Читаю ZIP-архив…");
    try {
      const images = await readZipImages(archive);
      let completed = 0;
      let skipped = 0;
      const failed = [];
      for (const image of images) {
        const filename = image.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Товар";
        try {
          const { data: existing } = await supabase.from("products").select("id").eq("name", filename).limit(1);
          if (existing?.length) {
            skipped++;
            setImportProgress(`Пропущено ${skipped}, загружено ${completed} из ${images.length}…`);
            continue;
          }
          const preparedImage = await prepareProductImage(image);
          const path = `${crypto.randomUUID()}.jpg`;
          const { error: uploadError } = await supabase.storage.from("product-images").upload(path, preparedImage, {
            upsert: false, contentType: "image/jpeg", cacheControl: "3600"
          });
          if (uploadError) throw new Error(uploadError.message);
          const { data: urlData } = supabase.storage.from("product-images").getPublicUrl(path);
          const { error: insertError } = await supabase.from("products").insert({
            name: filename,
            category: "",
            description: "",
            price: 0,
            image_url: urlData.publicUrl,
            active: true
          });
          if (insertError) throw new Error(insertError.message);
          completed++;
        } catch (fileError) {
          skipped++;
          failed.push(`${image.name}: ${fileError?.message || "ошибка обработки"}`);
        }
        setImportProgress(`Загружено ${completed}, пропущено ${skipped} из ${images.length}…`);
      }
      setImportProgress(`Готово: создано ${completed}, пропущено ${skipped}. ${failed.length ? "Неподдерживаемые или ошибочные файлы перечислены в сообщении." : ""}`);
      if (failed.length) setError(failed.slice(0, 8).join("\n"));
      await loadProducts();
    } catch (err) {
      setError(err?.message || "Не удалось импортировать ZIP.");
      setImportProgress("Импорт остановлен. Уже загруженные объявления сохранены.");
      await loadProducts();
    } finally {
      setImporting(false);
    }
  }

  async function deleteProduct(p) {
    if (!confirm(`Удалить «${p.name}»?`)) return;
    const { error } = await supabase.from("products").update({ active: false }).eq("id", p.id);
    if (error) setError(error.message); else loadProducts();
  }

  const totalStock = (p) => (p.product_variants || []).reduce((n, v) => n + Number(v.stock || 0), 0);

  if (!isConfigured) return <SetupGuide />;

  return <div className="app">
    <header className="topbar">
      <button className="brand" onClick={() => setPage("store")}><span className="brand-mark">I</span><span>ISTANBUL<small>FASHION STORE</small></span></button>
      <div className="topbar-actions">{isAdmin && <button className="outline small" onClick={() => setPage("admin")}>Управление</button>}</div>
      {isAdmin ? <button className="outline small" onClick={signOut}><LogOut size={15}/> Выйти</button> : <button className="outline small" onClick={() => setPage("account")}>Профиль</button>}
    </header>

    {page === "login" && <main className="login-wrap"><form className="login-card" onSubmit={signIn}><p className="eyebrow">ЗАКРЫТЫЙ ДОСТУП</p><h1>Вход в админку</h1><label>Email<input name="email" type="email" required placeholder="admin@example.com"/></label><label>Пароль<input name="password" type="password" required placeholder="Пароль"/></label><button className="primary">Войти</button>{error && <p className="error">{error}</p>}<div className="login-divider"><span>или</span></div><button type="button" className="google-login" onClick={signInGoogle}><Chrome size={17}/> Продолжить с Google</button></form></main>}

    {page === "store" && <main>
      <section className="hero"><p className="eyebrow">НОВАЯ КОЛЛЕКЦИЯ</p><h1>Стиль начинается<br/>с <i>ISTANBUL.</i></h1><p>Одежда на каждый день. Выбирай свой образ.</p><a className="hero-address" href="https://yandex.ru/navi/org/super_taxi/22692189593?si=2ayy541rggv8dy6yrtwpt8j0u8" target="_blank" rel="noreferrer"><MapPin size={16}/><span><b>ISTANBUL</b><small>Мирзо-Улугбекский район, массив Феруза-2, 9А</small></span><span className="address-arrow">↗</span></a><button className="light-button catalog-cta" onClick={() => document.getElementById("catalog")?.scrollIntoView({ behavior: "smooth" })}>Смотреть каталог <ArrowRight size={18}/></button><div className="hero-word">ISTANBUL</div></section>
      <section id="catalog" className="catalog"><div className="section-head"><div><p className="eyebrow">НАШ ВЫБОР</p><h2>Каталог</h2></div><div className="search"><Search size={17}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск товара"/></div></div>
        <div className="filters">{categories.map(c => <button key={c} className={category === c ? "selected" : ""} onClick={() => setCategory(c)}>{c}</button>)}</div><div className="catalog-tools"><label><SlidersHorizontal size={15}/> Сортировка<select value={sortOrder} onChange={e=>setSortOrder(e.target.value)}><option value="newest">Сначала новые</option><option value="price-low">Сначала дешевле</option><option value="price-high">Сначала дороже</option><option value="name">По названию</option></select></label><label>Размер<select value={sizeFilter} onChange={e=>setSizeFilter(e.target.value)}>{["Все размеры",...SIZES].map(x=><option key={x}>{x}</option>)}</select></label><label>От <input type="number" min="0" value={minPrice} onChange={e=>setMinPrice(e.target.value)} placeholder="0"/></label><label>До <input type="number" min="0" value={maxPrice} onChange={e=>setMaxPrice(e.target.value)} placeholder="Любая"/></label></div>
        {loading ? <p className="muted">Загружаем каталог…</p> : filtered.length === 0 ? <div className="empty"><Shirt size={30}/><p>Пока товаров нет.</p><span>Добавь первый товар через панель управления.</span></div> :
          <div className={`product-grid ${isAdmin ? "admin-edit-grid" : ""}`}>{filtered.map(p => <article className="product" key={p.id} role="button" tabIndex={0} onClick={() => { setSelectedProduct(p); setSelectedSize((p.product_variants||[]).find(v=>Number(v.stock)>0)?.size||""); setPage("product"); window.scrollTo({ top: 0, behavior: "smooth" }); }} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedProduct(p); setSelectedSize((p.product_variants||[]).find(v=>Number(v.stock)>0)?.size||""); setPage("product"); window.scrollTo({ top: 0, behavior: "smooth" }); } }}><div className="product-image">{p.image_url ? <img src={p.image_url} alt={p.name}/> : <div className="no-image"><ImagePlus/></div>}{p.category && <span className="tag">{p.category}</span>}{isAdmin && <button className="admin-card-edit" aria-label="Редактировать товар" title="Редактировать" onClick={e=>{e.stopPropagation();openEdit(p);}}><Pencil size={16}/><span>Изменить</span></button>}<button className={`favorite-button ${favoriteIds.includes(p.id)?"is-favorite":""}`} aria-label="Избранное" onClick={e=>{e.stopPropagation();toggleFavorite(p.id);}}><Heart size={17} fill={favoriteIds.includes(p.id)?"currentColor":"none"}/></button></div><div className="product-info"><div><h3>{p.name}</h3><p>{p.description}</p></div>{Number(p.price) > 0 && <strong>{money(p.price)}</strong>}</div>{(p.product_variants || []).length > 0 && <div className="sizes">{(p.product_variants || []).filter(v => v.stock > 0).map(v => <span key={v.id}>{v.size}</span>)}{totalStock(p) === 0 && <em>Нет в наличии</em>}</div>}</article>)}</div>}
      </section>
    </main>}

    {page === "product" && selectedProduct && <main className="product-page">
      <button className="back-link" onClick={() => { setPage("store"); setSelectedProduct(null); window.scrollTo({ top: 0, behavior: "smooth" }); }}><ArrowLeft size={17}/> <span>Назад в каталог</span></button>
      <div className="product-detail">
        <div className="detail-gallery">
          {selectedProduct.image_url ? <img src={selectedProduct.image_url} alt={selectedProduct.name}/> : <div className="detail-no-image"><ImagePlus size={42}/><span>Фотография не добавлена</span></div>}
          <span className="detail-image-label">ISTANBUL STORE</span>
        </div>
        <section className="detail-info">
          <p className="eyebrow">{selectedProduct.category || "КОЛЛЕКЦИЯ ISTANBUL"}</p>
          <div className="detail-title-row"><h1>{selectedProduct.name}</h1>{isAdmin && <button className="detail-edit-button" onClick={()=>openEdit(selectedProduct)}><Pencil size={16}/> Редактировать</button>}</div>
          <div className="detail-price">{Number(selectedProduct.price) > 0 ? <>{money(selectedProduct.price)} <small>сум</small></> : "Цена уточняется"}</div>
          <div className="detail-rule"/>
          <h3>Описание</h3>
          <p className="detail-description">{selectedProduct.description?.trim() || "Описание этого товара пока не добавлено."}</p>
          <div className="detail-rule"/>
          <h3>Размеры и наличие</h3>
          {(selectedProduct.product_variants || []).length ? <div className="detail-sizes">{selectedProduct.product_variants.map(v => <span key={v.id} className={Number(v.stock) > 0 ? "available" : "unavailable"}>{v.size}<small>{Number(v.stock) > 0 ? "В наличии" : "Нет"}</small></span>)}</div> : <p className="detail-muted">Информация о размерах пока не добавлена.</p>}
          <div className="detail-note"><Package size={18}/><span>Актуальная информация о товаре из каталога ISTANBUL.</span></div><label className="detail-size-select">Выбери размер<select value={selectedSize} onChange={e=>setSelectedSize(e.target.value)}><option value="">Выбрать размер</option>{(selectedProduct.product_variants||[]).filter(v=>Number(v.stock)>0).map(v=><option key={v.id} value={v.size}>{v.size} · осталось {v.stock}</option>)}</select></label><button className="detail-back-button add-cart-button" onClick={()=>addToCart(selectedProduct,selectedSize)}><ShoppingBag size={17}/> Добавить в корзину</button><button className="detail-back-button favorite-detail-button" onClick={()=>toggleFavorite(selectedProduct.id)}><Heart size={17} fill={favoriteIds.includes(selectedProduct.id)?"currentColor":"none"}/>{favoriteIds.includes(selectedProduct.id)?"В избранном":"В избранное"}</button>
          <a className="detail-back-button order-button" href="tel:+998901239020">Оформить заказ <span>☎</span></a>
          <button className="detail-back-button" onClick={() => { setPage("store"); setSelectedProduct(null); }}>Продолжить покупки <span>↗</span></button>
        </section>
      </div>
      <section className="detail-extra"><p className="eyebrow">ISTANBUL FASHION STORE</p><h2>Детали имеют значение.</h2><p>Изучите описание, доступные размеры и наличие перед покупкой.</p></section>
    </main>}


    {page === "favorites" && <main className="catalog utility-page"><div className="section-head"><div><p className="eyebrow">ВАША ПОДБОРКА</p><h2>Избранное</h2></div></div>{favoriteProducts.length?<div className="product-grid">{favoriteProducts.map(p=><article className="product" key={p.id} onClick={()=>{setSelectedProduct(p);setSelectedSize((p.product_variants||[]).find(v=>Number(v.stock)>0)?.size||"");setPage("product");}}><div className="product-image">{p.image_url&&<img src={p.image_url} alt={p.name}/>}{isAdmin && <button className="admin-card-edit" aria-label="Редактировать товар" onClick={e=>{e.stopPropagation();openEdit(p);}}><Pencil size={16}/><span>Изменить</span></button>}<button className="favorite-button is-favorite" onClick={e=>{e.stopPropagation();toggleFavorite(p.id);}}><Heart size={17} fill="currentColor"/></button></div><div className="product-info"><h3>{p.name}</h3><strong>{money(p.price)} сум</strong></div></article>)}</div>:<div className="empty"><Heart/><p>Пока ничего не сохранено</p><span>Нажми на сердечко в карточке товара.</span></div>}</main>}
    {page === "cart" && <main className="catalog utility-page cart-page"><div className="section-head"><div><p className="eyebrow">ВАШ ВЫБОР</p><h2>Корзина</h2></div></div>{cart.length?<><div className="cart-list">{cart.map(item=><article className="cart-row" key={item.key}>{item.image_url&&<img src={item.image_url} alt={item.name}/>}<div className="cart-row-info"><b>{item.name}</b><span>Размер: {item.size}</span><strong>{money(item.price)} сум</strong><div className="quantity"><button onClick={()=>changeCartQty(item.key,-1)}>−</button><span>{item.quantity}</span><button onClick={()=>changeCartQty(item.key,1)}>＋</button><button className="remove-cart" onClick={()=>removeCartItem(item.key)}>Удалить</button></div></div></article>)}</div><div className="cart-summary"><span>Итого</span><strong>{money(cartTotal)} сум</strong><button className="primary" onClick={completeOrder}>Оформить заказ</button><p>История хранится на этом устройстве.</p></div></>:<div className="empty"><ShoppingBag/><p>Корзина пока пуста</p><button className="primary" onClick={()=>setPage("store")}>Перейти в каталог</button></div>}</main>}

    {page === "account" && <main className="catalog utility-page account-page"><div className="account-card"><div className="account-avatar"><UserRound size={30}/></div><p className="eyebrow">ЛИЧНЫЙ КАБИНЕТ</p><h2>Мой профиль</h2>{session ? <><p className="account-email">{session.user?.email || "Google аккаунт"}</p><div className="account-links"><button onClick={()=>setPage("orders")}><History size={17}/> История заказов <ArrowRight size={16}/></button><button onClick={()=>setPage("favorites")}><Heart size={17}/> Избранное <ArrowRight size={16}/></button><button onClick={()=>setPage("cart")}><ShoppingBag size={17}/> Корзина <ArrowRight size={16}/></button></div><button className="outline account-logout" onClick={signOut}><LogOut size={16}/> Выйти из аккаунта</button></> : <><p>Войди, чтобы пользоваться профилем и персональными функциями магазина.</p><button className="google-login account-google" onClick={signInGoogle}><Chrome size={17}/> Продолжить с Google</button><button className="outline account-admin-login" onClick={()=>setPage("login")}>Вход администратора</button></>}{error && <p className="error">{error}</p>}</div></main>}
    {page === "orders" && <main className="catalog utility-page"><div className="section-head"><div><p className="eyebrow">ВАШИ ПОКУПКИ</p><h2>История заказов</h2></div></div>{orderHistory.length?<div className="orders-list">{orderHistory.map(order=><article className="order-card" key={order.id}><div className="order-card-head"><b>Заказ {order.id}</b><span>{new Date(order.date).toLocaleString("ru-RU")}</span></div>{order.items.map(item=><div className="order-item" key={item.key}>{item.name} · {item.size} × {item.quantity}<strong>{money(item.price*item.quantity)} сум</strong></div>)}<div className="order-card-foot"><span>{order.status}</span><b>{money(order.total)} сум</b></div></article>)}</div>:<div className="empty"><History/><p>Заказов пока нет</p></div>}</main>}

    {page === "admin" && (isAdmin ? <main className="admin">
      <div className="admin-heading"><div><p className="eyebrow">ПАНЕЛЬ УПРАВЛЕНИЯ</p><h1>Товары</h1><p className="muted">Добавляй товары, загружай фото и контролируй остатки.</p></div><div className="admin-buttons"><label className={`outline zip-import ${importing ? "disabled" : ""}`}><Package size={17}/> {importing ? "Импорт…" : "Импорт ZIP"}<input type="file" accept=".zip,application/zip" disabled={importing} onChange={importZip}/></label><button className="primary" onClick={openNew}><Plus size={17}/> Добавить товар</button></div></div>
      {importProgress && <p className="import-progress">{importProgress}</p>}
      <div className="stats"><div><Package/><span>Товаров</span><b>{products.length}</b></div><div><Boxes/><span>Единиц на складе</span><b>{products.reduce((n,p) => n + totalStock(p), 0)}</b></div><div><Shirt/><span>Категорий</span><b>{categories.length - 1}</b></div></div>
      {error && <p className="error">{error}</p>}
      <div className="table-wrap"><table><thead><tr><th>ТОВАР</th><th>ЦЕНА</th><th>РАЗМЕРЫ И ОСТАТКИ</th><th>ВСЕГО</th><th></th></tr></thead><tbody>
        {products.map(p => <tr key={p.id}><td><div className="table-product">{p.image_url ? <img src={p.image_url}/> : <div className="thumb-empty"/>}<div><b>{p.name}</b><small>{p.category}</small></div></div></td><td>{Number(p.price) > 0 ? money(p.price) : "—"}</td><td><div className="stock-list">{(p.product_variants || []).map(v => <span key={v.id} className={v.stock === 0 ? "out" : ""}>{v.size}: {v.stock}</span>)}</div></td><td><b>{totalStock(p)}</b></td><td><div className="actions"><button onClick={() => openEdit(p)} title="Изменить"><Pencil size={16}/></button><button onClick={() => deleteProduct(p)} title="Удалить"><Trash2 size={16}/></button></div></td></tr>)}
      </tbody></table></div>
    </main> : <main className="login-wrap"><div className="login-card"><h2>Нужен вход</h2><p>Войди как администратор, чтобы управлять товарами.</p><button className="primary" onClick={() => setPage("login")}>Перейти ко входу</button></div></main>)}

    {modal && <div className="modal-backdrop" onClick={() => setModal(false)}><form className="modal" onSubmit={saveProduct} onClick={e => e.stopPropagation()}><div className="modal-head"><div><p className="eyebrow">КАТАЛОГ</p><h2>{editing ? "Изменить товар" : "Новый товар"}</h2></div><button type="button" className="icon-button" onClick={() => setModal(false)}><X/></button></div>
      <label>Название товара<input value={draft.name} onChange={e => setDraft({...draft, name:e.target.value})} placeholder="Например, Hoodie Black" required/></label>
      <div className="two-col"><label>Категория<input value={draft.category} onChange={e => setDraft({...draft, category:e.target.value})} placeholder="Худи, футболки…"/></label><label>Цена<input type="number" min="0" step="1" value={draft.price} onChange={e => setDraft({...draft, price:e.target.value})} placeholder="450000" required/></label></div>
      <label>Описание<textarea rows="2" value={draft.description} onChange={e => setDraft({...draft, description:e.target.value})} placeholder="Краткое описание"/></label>
      <label className="upload"><ImagePlus/><span><b>Фотография товара</b><small>{draft.image?.name || (draft.image_url ? "Фото уже загружено · выбери новое, чтобы заменить" : "Нажми, чтобы выбрать фото")}</small></span><input type="file" accept="image/*" onChange={e => setDraft({...draft, image:e.target.files?.[0] || null})}/></label>
      <div><div className="label-row"><b>Размеры и остатки</b><small>Укажи количество для каждого размера</small></div><div className="size-editor">{SIZES.map(s => <label key={s}><span>{s}</span><input type="number" min="0" step="1" value={draft.sizes[s] ?? 0} onChange={e => setDraft({...draft, sizes:{...draft.sizes, [s]:e.target.value}})}/></label>)}</div></div>
      {error && <p className="error">{error}</p>}<div className="modal-actions"><button type="button" className="outline" onClick={() => setModal(false)}>Отмена</button><button className="primary">{editing ? "Сохранить изменения" : "Добавить товар"}</button></div>
    </form></div>}

    <nav className="bottom-nav" aria-label="Основная навигация">
      <button className={page === "store" || page === "product" ? "active" : ""} onClick={()=>{setPage("store");window.scrollTo({top:0,behavior:"smooth"});}}><Home size={21}/><span>Главная</span></button>
      <button className={page === "favorites" ? "active" : ""} onClick={()=>setPage("favorites")}><Heart size={21}/><span>Избранное</span>{favoriteIds.length>0&&<i>{favoriteIds.length}</i>}</button>
      <button className={"bottom-cart " + (page === "cart" ? "active" : "")} onClick={()=>setPage("cart")}><span className="bottom-cart-icon"><ShoppingBag size={23}/>{cart.length>0&&<i>{cart.length}</i>}</span><span>Корзина</span></button>
      <button className={page === "account" || page === "login" || page === "orders" ? "active" : ""} onClick={()=>setPage("account")}><UserRound size={21}/><span>Профиль</span></button>
    </nav>
    <footer>ISTANBUL <span>FASHION STORE</span></footer>
  </div>;
}

function SetupGuide() {
  return <div className="setup"><div className="setup-card"><div className="brand-mark">I</div><p className="eyebrow">ПЕРВЫЙ ЗАПУСК</p><h1>ISTANBUL</h1><p>Интерфейс магазина готов. Чтобы товары и фотографии сохранялись онлайн и были видны всем посетителям, подключи бесплатный проект Supabase.</p><ol><li>Создай проект на <a href="https://supabase.com" target="_blank" rel="noreferrer">supabase.com</a>.</li><li>В SQL Editor выполни содержимое файла <code>supabase-setup.sql</code> из этой папки.</li><li>В Project Settings → API скопируй Project URL и anon key в файл <code>.env</code> по примеру <code>.env.example</code>.</li><li>В Supabase → Authentication → Users создай пользователя администратора.</li><li>Перезапусти сайт командой <code>npm run dev</code>.</li></ol><p className="note">Не публикуй service_role key и не вставляй его в браузерный код. Админ-доступ защищён политиками базы данных.</p><p className="muted">После подключения войди через «Вход администратора» и добавляй товары.</p></div></div>;
}
