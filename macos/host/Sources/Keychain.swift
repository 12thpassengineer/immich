import CryptoKit
import Foundation
import Security

/// Encrypts and decrypts the vault key using a per-account 256-bit key stored in the macOS Keychain.
enum AccountEncryption {
    private static let service = "app.immich.macos.vault"
    private static let account = "vault-master-key"

    enum KeychainError: LocalizedError {
        case failed(OSStatus)
        case invalidData

        var errorDescription: String? {
            switch self {
            case .failed(let status):
                return "macOS Keychain error (\(status))."
            case .invalidData:
                return "The protected vault key could not be read."
            }
        }
    }

    private static func loadOrCreateKey() throws -> SymmetricKey {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data, data.count == 32 {
            return SymmetricKey(data: data)
        }
        if status != errSecItemNotFound {
            throw KeychainError.failed(status)
        }

        let newKey = SymmetricKey(size: .bits256)
        let keyData = newKey.withUnsafeBytes { Data($0) }
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: keyData,
        ]
        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw KeychainError.failed(addStatus)
        }
        return newKey
    }

    static func protect(_ text: String) throws -> String {
        let key = try loadOrCreateKey()
        guard let plain = text.data(using: .utf8) else {
            throw KeychainError.invalidData
        }
        let sealed = try AES.GCM.seal(plain, using: key)
        guard let combined = sealed.combined else {
            throw KeychainError.invalidData
        }
        return combined.base64EncodedString()
    }

    static func unprotect(_ encoded: String) throws -> String {
        let key = try loadOrCreateKey()
        guard let combined = Data(base64Encoded: encoded) else {
            throw KeychainError.invalidData
        }
        let box = try AES.GCM.SealedBox(combined: combined)
        let plain = try AES.GCM.open(box, using: key)
        guard let text = String(data: plain, encoding: .utf8) else {
            throw KeychainError.invalidData
        }
        return text
    }
}
