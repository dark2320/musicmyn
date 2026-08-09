# Musicmyn'i yayina alma (Render, ucretsiz)

Hedef: arkadaslarina tek bir link veriyorsun, tarayicida aciyorlar, oynuyorlar.

Kod tarafi hazir. Geriye **senin hesaplarinla** yapilacak 3 adim kaldi: GitHub'a
yukle, Render'da servisi kur, Spotify panelinde yeni Redirect URI'yi ekle.

---

## 0. Neyin nasil calisacagi (once bunu oku)

| | |
|---|---|
| **Hazir paketlerle oynamak** | Giris gerektirmez. Link'e giren herkes hemen oynar. Ses iTunes/Deezer 30 sn onizlemelerinden gelir. |
| **Kendi Spotify kutuphaneni oynamak** | Spotify girisi gerekir. |
| **Spotify motoruyla tam sarki calmak** | Spotify **Premium** gerekir. Premium olmayan arkadaslarinda oyun otomatik olarak onizleme motoruna duser; oyun yine calisir. |
| **Skor tablosu** | Kimlik dogrulamasi Spotify jetonu ile yapiliyor, yani skor gonderebilmek icin Spotify'a baglanmis olmak gerekir. |

**Spotify Client ID:** secilen davranis "herkes kendi ID'siyle girsin". Yani
Spotify'a baglanmak isteyen her arkadasin bir kerelik su adimlari yapar:

1. developer.spotify.com > Dashboard > **Create app**
2. Redirect URI olarak sitedeki **Ayarlar** panelinde yazan adresi birebir yapistirir
   (yayindan sonra bu `https://musicmyn.onrender.com/callback` gibi olacak; panelde
   kopyalanabilir kutu var).
3. Client ID'yi kopyalayip Musicmyn > Ayarlar > Spotify Client ID alanina yapistirir.

> Istersen bunu tek bir ID'ye indirebilirsin: Render'da `SPOTIFY_CLIENT_ID` ortam
> degiskenini kendi Client ID'nle doldurursan arkadaslarin hicbir sey girmez, sadece
> "Spotify'a baglan" der. Bedeli: Spotify uygulaman **Development mode**'dayken her
> arkadasinin e-postasini panelden User Management listesine eklemen gerekir ve sinir
> 25 kisidir. Client ID gizli bir deger degildir, PKCE akisi aynen kalir.
> (Kod ikisini de destekliyor; kullanicinin kendi girdigi ID her zaman onceliklidir.)

---

## 1. GitHub'a yukle

Depo zaten `git init` edilmis ve ilk commit atilmis durumda. Sadece GitHub'da bos
bir depo acip baglaman yeterli:

1. github.com > **New repository** > ad: `musicmyn` > **Private** secebilirsin > Create
   (README/gitignore ekleme, bos kalsin).
2. Sonra bu klasorde:

```bash
git remote add origin https://github.com/<KULLANICI-ADIN>/musicmyn.git
```

```bash
git push -u origin main
```

## 2. Render'da servisi kur

1. render.com > GitHub ile giris yap (kart istemez).
2. **New +** > **Blueprint** > `musicmyn` deposunu sec.
   Depodaki `render.yaml` dosyasi ayarlari (Node, `node server.js`, `HOST=0.0.0.0`,
   saglik kontrolu `/api/ping`, Frankfurt bolgesi) otomatik dolduracak.
3. **Apply** > birkac dakika. Bitince adresin belli olur:
   `https://musicmyn.onrender.com` (isim doluysa Render sonuna ek koyar).

Blueprint akisi yerine elle kurmak istersen: **New + > Web Service**, runtime `Node`,
Build Command **bos**, Start Command `node server.js`, ortam degiskeni `HOST=0.0.0.0`.

## 3. Spotify Redirect URI

Spotify Dashboard > uygulaman > **Settings** > Redirect URIs > yeni adresi ekle:

```
https://musicmyn.onrender.com/callback
```

Yerelde de calismaya devam etmek istiyorsan `http://127.0.0.1:5173/callback`
satirini **silme**, ikisi birden dursun. Adresin birebir ayni olmasi sart
(sonda `/` yok, `http`/`https` farki onemli).

Bu adimi arkadaslarin da kendi Spotify uygulamalarinda yapar (bkz. bolum 0).

---

## Bilmen gereken sinirlar

- **Ucretsiz plan uyur.** 15 dakika trafik almazsa servis uykuya gecer; uyandiktan
  sonraki ilk acilis ~30 saniye surer. Arkadaslarina "ilk acilis biraz yavas" de.
  Aylik 750 saat ucretsiz calisma hakki var, tek servis icin fazlasiyla yeter.
- **Skor tablosu kalici degil.** `.data/leaderboard.json` konteynerin diskinde
  duruyor; her yeni dagitimda ve servis yeniden basladiginda sifirlanir. Kalici
  olmasi gerekiyorsa Render'da plani ucretliye cikarip `/opt/render/project/src/.data`
  yoluna disk baglamak gerekir (o zaman skorlar kalir).
- **Yerel `.data` ve `.cache` klasorleri depoya girmiyor** (`.gitignore`), yani
  yerel skorlarin ve arama onbellegin yayina tasinmaz.
- **Gelistirme koprusu yayinda kapali.** `devbridge.js` yalnizca 127.0.0.1'e
  baglanmisken acilir; Render'da `HOST=0.0.0.0` oldugu icin `/api/dev/*` 404 doner.
  (Test edildi.)

## Guncelleme

Kodda degisiklik yaptiginda:

```bash
git add -A; git commit -m "aciklama"; git push
```

Render push'u gorup kendi kendine yeniden dagitir.

## Sorun giderme

| Belirti | Sebep / cozum |
|---|---|
| Render'da servis "unhealthy" | `/api/ping` cevap vermiyor demektir; loglarda `HOST` degerine bak, `0.0.0.0` olmali. |
| Spotify `INVALID_CLIENT: Invalid redirect URI` | Panele eklenen adres ile sitenin adresi birebir ayni degil. Ayarlar panelindeki kutudan kopyala. |
| Giris sonrasi "Spotify dogrulamasi basarisiz" | Jeton suresi dolmus ya da uygulama Development mode'da ve kullanici listede degil. |
| Ses hic gelmiyor | Tarayicilar kullanici etkilesimi olmadan ses calmiyor; sayfaya bir kere tiklamak gerekiyor. |
| Sarkilar bulunamiyor | Ayarlar > iTunes ulkesi degerini dene (TR/US). |
