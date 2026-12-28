Name:           omp-studio
Version:        0.1.0
Release:        1%{?dist}
Summary:        Unofficial desktop GUI for the oh-my-pi (OMP) coding agent harness
License:        Apache-2.0
URL:            https://github.com/sirruserror/omp-studio
Source0:        %{url}/archive/refs/tags/v%{version}.tar.gz

BuildRequires:  cargo rust pkgconf-pkg-config
BuildRequires:  webkit2gtk4.1-devel gtk3-devel
Requires:       webkit2gtk4.1 gtk3

%description
OMP Studio is an independent Rust/Tauri desktop app for the OMP coding agent harness.
Not affiliated with the oh-my-pi project.

%prep
%autosetup -n %{name}-%{version}

%build
cd src-tauri
cargo build --release --locked

%install
install -Dm755 src-tauri/target/release/omp-studio %{buildroot}%{_bindir}/omp-studio
install -Dm644 packaging/linux/omp-studio.desktop %{buildroot}%{_datadir}/applications/omp-studio.desktop
install -Dm644 src-tauri/icons/icon.png %{buildroot}%{_datadir}/icons/hicolor/512x512/apps/omp-studio.png
install -Dm644 LICENSE %{buildroot}%{_licensedir}/%{name}/LICENSE
install -Dm644 NOTICE %{buildroot}%{_licensedir}/%{name}/NOTICE

%files
%license LICENSE NOTICE
%{_bindir}/omp-studio
%{_datadir}/applications/omp-studio.desktop
%{_datadir}/icons/hicolor/512x512/apps/omp-studio.png
